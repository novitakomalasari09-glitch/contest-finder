'use strict';
// Records one real search so the public demo can replay it. Sends nothing anywhere.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'record-'));
const { hunt, digest } = require('../agent');
const wishes = require('./wishes.json');

const events = [];
hunt(wishes, (e) => { events.push(e); console.log(e.text || `${e.result.verdict}: ${e.result.name}`); }).then((report) => {
  const message = digest(report.results.filter((r) => ['enter', 'check'].includes(r.verdict)));
  fs.writeFileSync(path.join(__dirname, 'sample.json'), JSON.stringify({ recordedAt: report.at, wishes, events, message }, null, 1));
}).catch((e) => { console.error(e.message); process.exitCode = 1; });
