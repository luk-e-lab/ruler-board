#!/usr/bin/env node
// Codex 플러그인 설정(.mcp.json, hooks/hooks.json)의 경로를 이 저장소를 받은 위치로 맞춘다.
//   node plugins/ruler/set-paths.js        → 이 폴더 기준으로 다시 씀(여러 번 실행해도 됨)
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..').replace(/\\/g, '/');
for (const f of ['.mcp.json', path.join('hooks', 'hooks.json')]) {
  const file = path.join(__dirname, f);
  const t = fs.readFileSync(file, 'utf8');
  // 자리표시자 또는 예전 위치(…/server/mcp.js, …/plugins/ruler/hooks/codex-hook.js 앞부분)를 이 위치로
  const out = t.split('<ruler-board 폴더>').join(ROOT)
    .replace(/"[^"]*?(\/server\/mcp\.js)"/g, (m, tail) => JSON.stringify(ROOT + tail))
    .replace(/node [^"]*?(\/plugins\/ruler\/hooks\/codex-hook\.js)/g, (m, tail) => 'node ' + ROOT + tail);
  fs.writeFileSync(file, out);
  console.log('맞춤:', file, '→', ROOT);
}
