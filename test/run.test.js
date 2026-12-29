'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-'));
const lib = require('../lib');
const { hunt, notify } = require('../agent');

const NOW = Date.parse('2026-12-29T00:00:00Z');
const RULES = 'Open to adults everywhere. Entry is free. Submissions close January 20, 2027 at 23:59 UTC. Government employees are not eligible.';
const page = (text, url = 'https://example.org/c') => ({ url, html: text, text });

test('blocks internal addresses and the Sprite gateway', async () => {
  for (const u of ['http://sprite.internal/v1/gateway/x', 'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.1.1/', 'http://10.0.0.2/', 'file:///etc/passwd', 'http://localhost:8080/']) {
    await assert.rejects(lib.assertPublicUrl(u), undefined, u);
  }
  await assert.rejects(lib.assertPublicUrl('https://evil.example/', { lookup: async () => [{ address: 'fdaa::1' }] }));
});

test('checks every redirect', async () => {
  const fetchImpl = async () => new Response(null, { status: 302, headers: { location: 'http://sprite.internal/v1/gateway' } });
  await assert.rejects(lib.fetchPage('https://1.1.1.1/', { fetchImpl }), /blocked/);
});

test('ignores text hidden in comments and scripts', () => {
  assert.equal(lib.htmlToText('<p>Hi</p><!-- first 500 only --><script>x()</script>'), 'Hi');
});

test('an invented quote never produces a yes', () => {
  const facts = { deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027', checks: [{ requirement: 'country', status: 'pass', quote: 'Indonesia is welcome to join' }] };
  const r = lib.judge(facts, [page(RULES)], { now: NOW });
  assert.equal(r.verdict, 'check');
  assert.equal(r.checks[0].quote, '');
});

test('code decides the verdict from proven facts', () => {
  const base = { deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027' };
  const ok = { kind: 'country', requirement: 'country', status: 'pass', quote: 'Open to adults everywhere.' };
  assert.equal(lib.judge({ ...base, checks: [ok] }, [page(RULES)], { now: NOW }).verdict, 'enter');
  const no = { requirement: 'job', status: 'fail', quote: 'Government employees are not eligible.' };
  assert.equal(lib.judge({ ...base, checks: [ok, no] }, [page(RULES)], { now: NOW }).verdict, 'blocked');
  assert.equal(lib.judge({ ...base, checks: [ok] }, [page(RULES)], { now: Date.parse('2027-02-01') }).verdict, 'closed');
});

test('a fragment is not proof, and a guess is not shown', () => {
  const facts = { checks: [
    { kind: 'country', requirement: 'country', status: 'pass', quote: 'Government employees', note: 'fine' },
    { kind: 'fee', requirement: 'fee', status: 'unclear', quote: '', note: 'This contest is free.' },
  ] };
  const r = lib.judge(facts, [page(RULES)], { now: NOW });
  assert.deepEqual(r.checks.map((c) => [c.status, c.quote, c.note]), [['unclear', '', ''], ['unclear', '', '']]);
});

test('hunts end to end and messages each contest once', async () => {
  const ask = async (prompt, { tools } = {}) => tools
    ? '{"candidates":[{"name":"Demo","url":"https://example.org/c"},{"name":"Broken","url":"https://example.org/x"}]}'
    : JSON.stringify({ name: 'Demo', deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027', checks: [{ kind: 'country', requirement: 'country', status: 'pass', quote: 'Open to adults everywhere.' }] });
  const fetchPage = async (u) => { if (u.endsWith('/x')) throw new Error('page returned 404'); return page(RULES + ' '.repeat(5) + 'More details. '.repeat(40), u); };
  const report = await hunt({ timeZone: 'Asia/Makassar' }, () => {}, { ask, fetchPage, now: NOW });
  assert.deepEqual(report.results.map((r) => r.verdict), ['enter', 'unread']);
  assert.match(report.results[0].deadline.local, /21 Jan 2027/);
  let calls = 0;
  const opts = { sendUrl: 'http://gateway.test/sendMessage', chatId: '1', fetchImpl: async () => { calls++; return { ok: true }; } };
  assert.equal((await notify(report, opts)).sent, 1);
  assert.equal((await notify(report, opts)).sent, 0);
  assert.equal(calls, 1);
});

test('no yes without proof of who may enter, or of the fee when only free is wanted', () => {
  const base = { deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027' };
  const country = { kind: 'country', status: 'pass', quote: 'Open to adults everywhere.' };
  const fee = { kind: 'fee', status: 'pass', quote: 'Entry is free.' };
  assert.equal(lib.judge({ ...base, checks: [fee] }, [page(RULES)], { now: NOW }).verdict, 'check');
  assert.equal(lib.judge({ ...base, checks: [country] }, [page(RULES)], { now: NOW, freeOnly: true }).verdict, 'check');
  assert.equal(lib.judge({ ...base, checks: [country, fee] }, [page(RULES)], { now: NOW, freeOnly: true }).verdict, 'enter');
});

test('follows a list site to the organizer only through a real link', async () => {
  const long = RULES + ' More details.'.repeat(40);
  const listing = { url: 'https://list.example/c', html: '<a href="https://organizer.example/c">site</a>', text: long };
  const facts = (extra) => JSON.stringify({ name: 'Demo', deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027', checks: [{ kind: 'country', status: 'pass', quote: 'Open to adults everywhere.' }], ...extra });
  const run = async (officialUrl) => {
    const read = [];
    const ask = async (prompt, { tools } = {}) => {
      if (tools) return '{"candidates":[{"name":"Demo","url":"https://list.example/c"}]}';
      return prompt.includes('<page url="https://list.example') ? facts({ page_type: 'listing', official_url: officialUrl }) : facts({ page_type: 'organizer' });
    };
    const fetchPage = async (u) => { read.push(u); return u === listing.url ? listing : page(long, u); };
    const report = await hunt({}, () => {}, { ask, fetchPage, now: NOW });
    return { read, result: report.results[0] };
  };
  const good = await run('https://organizer.example/c');
  assert.equal(good.result.url, 'https://organizer.example/c');
  assert.equal(good.result.verdict, 'enter');
  const invented = await run('https://attacker.example/c');
  assert.ok(!invented.read.includes('https://attacker.example/c'));
  assert.equal(invented.result.verdict, 'check');
});

test('searches again, avoiding sites that refuse automated reading', async () => {
  const prompts = [];
  const read = [];
  const ask = async (prompt, { tools } = {}) => {
    if (tools) {
      if (prompt.includes('public social posts')) return '{"candidates":[]}';
      prompts.push(prompt);
      return prompts.length === 1
        ? '{"candidates":[{"name":"Shut","url":"https://shut.example/a"}]}'
        : '{"candidates":[{"name":"Shut again","url":"https://shut.example/b"},{"name":"Demo","url":"https://example.org/c"}]}';
    }
    return JSON.stringify({ name: 'Demo', checks: [] });
  };
  const fetchPage = async (u) => { read.push(u); if (u.includes('shut.')) throw new Error('page returned 403'); return page(RULES + ' More details.'.repeat(40), u); };
  const report = await hunt({}, () => {}, { ask, fetchPage, now: NOW });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /do not use them: shut\.example/);
  assert.ok(!read.includes('https://shut.example/b'));
  assert.equal(report.results.length, 2);
});

test('nothing joins without a tap, and each reminder goes out once', async () => {
  const agenda = require('../agenda');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-'));
  const deadline = { iso: '2027-01-05T00:00:00+00:00', local: '5 Jan 2027' };
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ results: [{ url: 'https://example.org/c', name: 'Demo, the; contest', deadline }] }));
  assert.deepEqual(agenda.joined(dir, NOW), []);
  assert.throws(() => agenda.decide(dir, 'https://other.example/', 'join'), /unknown contest/);
  agenda.decide(dir, 'https://example.org/c', 'join');
  const sent = [];
  const send = async (t) => sent.push(t);
  await assert.rejects(agenda.remind(dir, async () => { throw new Error('down'); }, NOW));
  assert.equal(await agenda.remind(dir, send, NOW), 1);            // 7 days
  assert.equal(await agenda.remind(dir, send, NOW), 0);
  assert.equal(await agenda.remind(dir, send, NOW + 4 * 86_400_000), 1); // 3 days
  assert.equal(await agenda.remind(dir, send, NOW + 6 * 86_400_000), 1); // 1 day
  assert.equal(await agenda.remind(dir, send, NOW + 8 * 86_400_000), 0); // closed
  const ics = agenda.calendar(dir, NOW);
  assert.match(ics, /DTSTART:20270105T000000Z/);
  assert.match(ics, /Demo\\, the\\; contest/);
  agenda.decide(dir, 'https://example.org/c', 'remove');
  assert.deepEqual(agenda.joined(dir, NOW), []);
});

test('a social post is a lead, never the page that is read', async () => {
  const read = [];
  const ask = async (prompt, { tools } = {}) => tools
    ? '{"candidates":[{"name":"Post","url":"https://x.com/a/status/1"},{"name":"Demo","url":"https://example.org/social","found_on":"https://www.reddit.com/r/contests/1"},{"name":"Fake","url":"https://example.org/fake","found_on":"https://evil.example/x"}]}'
    : JSON.stringify({ name: 'Demo', checks: [] });
  const fetchPage = async (u) => { read.push(u); return page(RULES + ' More details.'.repeat(40), u); };
  const report = await hunt({ maxResults: 2 }, () => {}, { ask, fetchPage, now: NOW });
  assert.ok(!read.some((u) => u.includes('x.com')));
  assert.deepEqual(report.results.map((r) => r.foundOn).sort(), [null, 'https://www.reddit.com/r/contests/1'].sort());
});

test('looks at social posts on their own, and a failure there does not stop the hunt', async () => {
  const prompts = [];
  const ask = async (prompt, { tools } = {}) => {
    if (!tools) return JSON.stringify({ name: 'Demo', checks: [] });
    prompts.push(prompt);
    if (prompt.includes('public social posts')) throw new Error('social search failed');
    return '{"candidates":[{"name":"Demo","url":"https://example.org/social-fallback"}]}';
  };
  const fetchPage = async (url) => ({ url, html: '', text: 'Contest rules. '.repeat(40) });
  const report = await hunt({ want: 'x', maxResults: 1 }, () => {}, { ask, fetchPage, now: Date.parse('2026-12-29T00:00:00Z') });
  assert.equal(report.results.length, 1);
  assert.equal(prompts.filter((p) => p.includes('public social posts')).length, 1);
});

test('a submission window that is over is closed, an opening date is not', () => {
  const run = (quote, now) => lib.judge({ deadline_quote: quote, checks: [] }, [page(quote)], { now: Date.parse(now) }).verdict;
  assert.equal(run('open call for submissions: May-September 2026', '2026-12-29'), 'closed');
  assert.equal(run('open call for submissions: May-September 2026', '2026-09-30'), 'check');
  assert.equal(run('Submissions close on September 30, 2026', '2026-12-29'), 'closed');
  assert.equal(run('Submissions open from May 2026', '2026-12-29'), 'check');
  assert.equal(run('Submit between November 2026 and March 2027', '2026-12-29'), 'check');
});

test('an avoided topic blocks with proof, and only asks for a check without it', () => {
  const facts = (quote) => ({ deadline_iso: '2027-01-20T23:59:00+00:00', deadline_quote: 'Submissions close January 20, 2027', checks: [
    { kind: 'country', status: 'pass', quote: 'Indonesia is welcome to join' },
    { kind: 'avoid', status: quote ? 'fail' : 'unclear', quote, note: 'sponsor to check' }] });
  const text = 'Indonesia is welcome to join. Submissions close January 20, 2027. Sponsored by Example Token Chain.';
  assert.equal(lib.judge(facts('Sponsored by Example Token Chain'), [page(text)], { now: NOW }).verdict, 'blocked');
  const unsureFacts = facts('Sponsored by Example Token Chain');
  unsureFacts.checks[1].status = 'unclear';
  const unsure = lib.judge(unsureFacts, [page(text)], { now: NOW });
  assert.equal(unsure.verdict, 'check');
  assert.equal(unsure.checks[1].kind, 'avoid');
  assert.equal(lib.judge(facts(''), [page(text)], { now: NOW }).verdict, 'enter');
});

test('a listed name anywhere on the page blocks, but not as part of another word', () => {
  const facts = { checks: [{ kind: 'country', status: 'pass', quote: 'Indonesia is welcome to join' }] };
  const run = (text) => lib.judge(facts, [page(text)], { now: NOW, avoidNames: ['LTX', 'D-ID'] });
  assert.equal(run('Indonesia is welcome to join. Sponsors: Acme Awards, LTX Awards.').verdict, 'blocked');
  assert.equal(run('Indonesia is welcome to join. Our VOLTXR and paid-idea tracks.').verdict, 'check');
});
