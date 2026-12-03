#!/usr/bin/env node
/* 시험용 가짜 npx — 'firebase-tools@13 …' 호출을 흉내 내고 모든 호출을 기록한다. 상태: FAKE_FB_STATE(JSON 파일) */
'use strict';
const fs = require('fs');
const F = process.env.FAKE_FB_STATE, st = JSON.parse(fs.readFileSync(F, 'utf8'));
const a = process.argv.slice(2); if (a[0] === '-y') a.shift();
const tool = a.shift(); st.calls.push([tool].concat(a.map(x => /cl-sec-/.test(x) ? '<tmp>' : x)));
const out = (o) => process.stdout.write(typeof o === 'string' ? o : JSON.stringify(o));
const save = () => fs.writeFileSync(F, JSON.stringify(st, null, 1));
let code = 0;
if (/^firebase-tools/.test(tool)) {
  const cmd = a[0];
  if (cmd === 'projects:list') out({ status: 'success', result: st.projects.map(p => ({ projectId: p })) });
  else if (cmd === 'apps:list') out({ status: 'success', result: st.apps });
  else if (cmd === 'apps:create') { const app = { appId: '1:123:web:abc', displayName: a[2] }; st.apps.push(app); out({ status: 'success', result: app }); }
  else if (cmd === 'apps:sdkconfig') out({ status: 'success', result: { sdkConfig: { apiKey: 'AIzaFAKEKEY', authDomain: 'p.firebaseapp.com', projectId: st.projects[0], appId: a[2] } } });
  else if (cmd === 'database:instances:list') out({ status: 'success', result: st.db });
  else if (cmd === 'database:instances:create') st.db.push({ name: a[1] });
  else if (cmd === 'functions:secrets:access') { if (a[1] in st.secrets) out(st.secrets[a[1]]); else code = 1; }
  else if (cmd === 'functions:secrets:set') { const f = a[a.indexOf('--data-file') + 1]; st.secrets[a[1]] = fs.readFileSync(f, 'utf8'); st.secretMode = (fs.statSync(f).mode & 0o777).toString(8); }
  else if (cmd === 'deploy') st.deployed.push(a[a.indexOf('--only') + 1]);
} else if (/^vercel/.test(tool)) out('https://coin-lotto.vercel.app');
save(); process.exit(code);
