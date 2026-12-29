'use strict';
// Private page for the owner. The Sprite URL stays private: only the owner can open it.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { hunt, notify, loadWishes, DATA } = require('./agent');
const agenda = require('./agenda');

let busy = false;
const DEMO = process.env.DEMO === '1';
const sample = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'demo', 'sample.json'), 'utf8'));
const FONTS = ['/fonts/atkinson.ttf', '/fonts/atkinson-bold.ttf', '/fonts/bricolage.ttf'];
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

async function demoApi(req, res) {
  const { recordedAt, wishes, events, message } = sample();
  if (req.method === 'GET' && req.url === '/api/state') {
    return json(res, 200, { demo: { recordedAt }, wishes, latest: null, agenda: [], skipped: [] });
  }
  if (req.method === 'POST' && req.url === '/api/hunt') {
    const delay = Number(process.env.DEMO_DELAY ?? 700);
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    for (const event of [...events, { step: 'message', text: message }, { step: 'done', text: 'Replay finished' }]) {
      if (res.destroyed) return;
      res.write(JSON.stringify(event) + '\n');
      await new Promise((done) => setTimeout(done, delay));
    }
    return res.end();
  }
  json(res, 404, { error: 'not available in the demo' });
}

function cleanWishes(input, base) {
  const out = { ...base };
  for (const key of ['want', 'country', 'about', 'avoid', 'language', 'timeZone']) {
    if (typeof input[key] === 'string') out[key] = input[key].slice(0, 500);
  }
  if (typeof input.freeOnly === 'boolean') out.freeOnly = input.freeOnly;
  return out;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  }
  if (req.method === 'GET' && FONTS.includes(req.url)) {
    res.writeHead(200, { 'content-type': 'font/ttf', 'cache-control': 'max-age=86400' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', req.url)));
  }
  if (DEMO) return demoApi(req, res).catch((e) => res.destroy(e));
  if (req.method === 'GET' && req.url === '/api/state') {
    const file = path.join(DATA, 'latest.json');
    return json(res, 200, {
      wishes: loadWishes(), latest: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
      agenda: agenda.joined(DATA), skipped: agenda.load(DATA).filter((i) => i.status === 'skip').map((i) => i.url),
    });
  }
  if (req.method === 'GET' && req.url === '/agenda.ics') {
    res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="contests.ics"' });
    return res.end(agenda.calendar(DATA));
  }
  if (req.method === 'POST' && req.url === '/api/decide') {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON only' });
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 5000) throw new Error('request too large'); }
      const { url, choice } = JSON.parse(body);
      agenda.decide(DATA, url, choice);
      return json(res, 200, { agenda: agenda.joined(DATA) });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (req.method === 'POST' && req.url === '/api/hunt') {
    // A JSON content type cannot be sent cross-site without permission, so other websites cannot start a hunt.
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON only' });
    if (busy) return json(res, 409, { error: 'A hunt is already running' });
    busy = true;
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 5000) throw new Error('request too large'); }
      const wishes = cleanWishes(JSON.parse(body || '{}'), loadWishes());
      fs.mkdirSync(DATA, { recursive: true });
      fs.writeFileSync(path.join(DATA, 'wishes.json'), JSON.stringify(wishes, null, 1));
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      const emit = (e) => res.write(JSON.stringify(e) + '\n');
      const report = await hunt(wishes, emit);
      const note = await notify(report).catch((e) => ({ sent: 0, reason: e.message }));
      emit({ step: 'done', text: note.reason || `${note.sent} sent to your phone` });
      res.end();
    } catch (e) {
      if (res.headersSent) res.end(JSON.stringify({ step: 'error', text: e.message }) + '\n');
      else json(res, 400, { error: e.message });
    } finally { busy = false; }
    return;
  }
  json(res, 404, { error: 'not found' });
});

if (require.main === module) server.listen(Number(process.env.PORT) || 8080, () => console.log('Contest Finder is ready'));
module.exports = { server, cleanWishes };
