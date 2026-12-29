'use strict';
// Pure helpers: safe page fetching, text extraction, quote proof and verdicts.
const dns = require('node:dns').promises;
const net = require('node:net');

const MAX_PAGE_BYTES = 1_500_000;

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || /^fe[89ab]/.test(v) || v.startsWith('ff');
}

// A search result or a page link must never reach the Sprite gateway or any internal service.
async function assertPublicUrl(raw, { lookup = dns.lookup } = {}) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('unsupported protocol');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host.includes('.') && !host.includes(':')) throw new Error('blocked host');
  if (/\.(internal|local|localhost|flycast|home|lan)$/.test(host)) throw new Error('blocked host');
  const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error('blocked address');
  return url;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

// Commented-out and hidden-in-code text is removed, so it can never be used as proof.
function htmlToText(html) {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(stripped).replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
}

function ruleLinks(html, baseUrl, limit = 2) {
  const out = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const m of clean.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = `${m[1]} ${m[2].replace(/<[^>]+>/g, ' ')}`;
    if (!/official[\s-]*rules|\brules\b|terms|eligib|\bfaq\b|guidelines/i.test(label)) continue;
    if (/privacy|cookie|terms[\s-]*of[\s-]*(service|use)/i.test(label) && !/contest|challenge|competition|hackathon/i.test(label)) continue;
    try {
      const u = new URL(decodeEntities(m[1]), baseUrl);
      u.hash = '';
      if (/^https?:$/.test(u.protocol) && u.href !== baseUrl && !out.includes(u.href)) out.push(u.href);
    } catch { /* ignore broken links */ }
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchPage(raw, { fetchImpl = fetch, allowPrivate = false, timeoutMs = 12000 } = {}) {
  let current = raw;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 5; hop++) {
    if (!allowPrivate) await assertPublicUrl(current); // checked again after every redirect
    const res = await fetchImpl(current, {
      redirect: 'manual', signal,
      headers: { 'user-agent': 'ContestFinder/1.0', accept: 'text/html,text/plain' },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).href;
      continue;
    }
    if (!res.ok) throw new Error(`page returned ${res.status}`);
    if (!/text\/(html|plain)|xhtml/i.test(res.headers.get('content-type') || '')) throw new Error('not a web page');
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > MAX_PAGE_BYTES) break;
    }
    const html = Buffer.concat(chunks).toString('utf8');
    return { url: current, html, text: htmlToText(html) };
  }
  throw new Error('too many redirects');
}

const normalize = (s) => String(s || '')
  .normalize('NFKC').toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/\s+/g, ' ').trim();

// Proof rule: a quote counts only if it is really on a page we read.
function findQuote(quote, pages) {
  const q = normalize(quote).replace(/^["'.… ]+|["'.… ]+$/g, '');
  if (q.length < 8) return null;
  return pages.find((p) => normalize(p.text).includes(q))?.url ?? null;
}

function daysLeft(iso, now) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.floor((t - now) / 86_400_000);
}

function formatInZone(iso, timeZone) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const options = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return `${new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(t)} (${timeZone})`;
  } catch {
    return `${new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(t)} (UTC)`;
  }
}

// Some pages give only a window such as "May-September 2026". When its last month is over, it is closed.
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SAYS_END = new RegExp(`\\b(deadline|closes?|closing|until|ends?|due|before)\\b|\\b(${MONTH})\\b[\\s\\d,.]*(-|–|—|\\bto\\b)\\s*(${MONTH})\\b`, 'i');

function windowPassed(quote, now) {
  const text = String(quote);
  // A date that only says when something opens does not close it.
  if (!SAYS_END.test(text)) return false;
  const dates = new RegExp(`\\b(${MONTH})\\b\\.?\\s*(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s*)?(20\\d\\d)\\b`, 'gi');
  // The 2nd of the next month, so no time zone closes it early.
  const ends = [...text.matchAll(dates)].map((m) => Date.UTC(Number(m[2]), MONTH_NAMES.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, 2));
  return ends.length > 0 && Math.max(...ends) < now;
}

const capital = (s) => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());

// The model only reports facts. This code, not the model, decides the verdict.
function judge(facts, pages, { now = Date.now(), timeZone = 'UTC', freeOnly = false, avoidNames = [] } = {}) {
  const checks = (Array.isArray(facts.checks) ? facts.checks : []).slice(0, 8).map((c) => {
    // A sentence, not a fragment: two words such as a site name prove nothing.
    const source = String(c.quote || '').trim().split(/\s+/).length >= 3 ? findQuote(c.quote, pages) : null;
    const claimed = ['pass', 'fail', 'unclear'].includes(c.status) ? c.status : 'unclear';
    return {
      kind: ['country', 'fee', 'avoid'].includes(c.kind) ? c.kind : 'limit',
      requirement: capital(String(c.requirement || '').slice(0, 160)),
      status: source ? claimed : 'unclear',
      quote: source ? String(c.quote).slice(0, 400) : '',
      source,
      // Without a line from the page, the model's remark is only a guess, so it is dropped.
      note: source ? capital(String(c.note || '').slice(0, 240)) : '',
    };
  });
  // "Nothing found" is not a warning: an avoided topic counts only with a line from the page.
  for (let i = checks.length - 1; i >= 0; i--) {
    if (checks[i].kind === 'avoid' && (!checks[i].source || checks[i].status === 'pass')) checks.splice(i, 1);
  }
  // Names the owner listed are looked up by code, so a sponsor far down the page is not missed.
  for (const name of avoidNames) {
    const word = new RegExp(`(?<![a-z0-9])${String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i');
    for (const page of pages) {
      const hit = word.exec(page.text);
      if (!hit) continue;
      const quote = page.text.slice(Math.max(0, hit.index - 60), hit.index + 90).replace(/\s+/g, ' ').trim();
      checks.push({ kind: 'avoid', requirement: `Avoid ${name}`, status: 'fail', quote, source: page.url, note: `The page names ${name}, which is on your avoid list.` });
      break;
    }
  }
  const source = findQuote(facts.deadline_quote, pages);
  const hasTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(\.\d+)?(Z|[+-]\d\d:?\d\d)$/.test(facts.deadline_iso || '');
  const left = source && hasTime ? daysLeft(facts.deadline_iso, now) : null;
  const deadline = {
    iso: left === null ? null : facts.deadline_iso,
    raw: source ? String(facts.deadline_quote).slice(0, 200) : '',
    local: left === null ? null : formatInZone(facts.deadline_iso, timeZone),
    daysLeft: left,
    source,
  };
  let verdict = 'enter';
  if (left === null ? source && windowPassed(facts.deadline_quote, now) : left < 0) verdict = 'closed';
  else if (checks.some((c) => c.status === 'fail')) verdict = 'blocked';
  else {
    const needed = freeOnly ? ['country', 'fee'] : ['country'];
    const proven = needed.every((kind) => checks.some((c) => c.kind === kind && c.status === 'pass'));
    if (left === null || !proven || checks.some((c) => c.status === 'unclear')) verdict = 'check';
  }
  return { verdict, checks, deadline };
}

function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('model returned no JSON');
  return JSON.parse(s.slice(a, b + 1));
}

module.exports = { isPrivateAddress, assertPublicUrl, htmlToText, ruleLinks, fetchPage, findQuote, judge, parseJson };
