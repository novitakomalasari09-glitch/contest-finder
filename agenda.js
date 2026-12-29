'use strict';
// The owner's choices: what to join, what to skip, and when to remind.
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86_400_000;
const STEPS = [1, 3, 7]; // days before the deadline

const read = (dir, name, fallback) => {
  const file = path.join(dir, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
};
const load = (dir) => read(dir, 'agenda.json', []);
const save = (dir, items) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agenda.json'), JSON.stringify(items, null, 1));
};

// Only the owner's tap calls this. The agent never joins anything by itself.
function decide(dir, url, choice) {
  if (!['join', 'skip', 'remove'].includes(choice)) throw new Error('unknown choice');
  const items = load(dir);
  const old = items.find((i) => i.url === url);
  const found = read(dir, 'latest.json', { results: [] }).results.find((r) => r.url === url);
  if (!old && !found) throw new Error('unknown contest');
  const rest = items.filter((i) => i.url !== url);
  if (choice !== 'remove') {
    rest.push({
      url,
      name: found?.name ?? old.name,
      deadline: found?.deadline?.iso ?? old?.deadline ?? null,
      local: found?.deadline?.local ?? old?.local ?? null,
      status: choice,
      reminded: old?.reminded ?? [],
    });
  }
  save(dir, rest);
  return rest;
}

const daysUntil = (iso, now) => (iso ? Math.floor((Date.parse(iso) - now) / DAY) : null);

function joined(dir, now = Date.now()) {
  return load(dir)
    .filter((i) => i.status === 'join')
    .map((i) => ({ ...i, daysLeft: daysUntil(i.deadline, now) }))
    .sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

// Each reminder step is sent once, and is marked only after the message really went out.
async function remind(dir, send, now = Date.now()) {
  const items = load(dir);
  const due = [];
  for (const item of items) {
    if (item.status !== 'join' || !item.deadline || Date.parse(item.deadline) < now) continue;
    const days = daysUntil(item.deadline, now);
    const step = STEPS.find((s) => days <= s);
    if (step !== undefined && !item.reminded.includes(step)) due.push({ item, step, days });
  }
  if (!due.length) return 0;
  await send(due.map(({ item, days }) =>
    `⏰ ${days === 0 ? 'Less than a day' : `${days} day(s)`} left: ${item.name}\nDeadline: ${item.local}\n${item.url}`).join('\n\n'));
  for (const { item, step } of due) item.reminded.push(...STEPS.filter((s) => s >= step && !item.reminded.includes(s)));
  save(dir, items);
  return due.length;
}

const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/[\r\n]+/g, ' ');
const icsTime = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

// A calendar file the owner can add to the phone, with its own alarms.
function calendar(dir, now = Date.now()) {
  const events = joined(dir, now).filter((i) => i.deadline).flatMap((i) => [
    'BEGIN:VEVENT',
    `UID:${Buffer.from(i.url).toString('base64url')}@contest-finder`,
    `DTSTAMP:${icsTime(now)}`,
    `DTSTART:${icsTime(i.deadline)}`,
    `SUMMARY:${icsText(`Deadline: ${i.name}`)}`,
    `DESCRIPTION:${icsText(i.url)}`,
    ...STEPS.flatMap((s) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Contest deadline', `TRIGGER:-P${s}D`, 'END:VALARM']),
    'END:VEVENT',
  ]);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Contest Finder//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

module.exports = { load, decide, joined, remind, calendar };
