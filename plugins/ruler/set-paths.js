#!/usr/bin/env node
// Codex 플러그인 설정(.mcp.json, hooks/hooks.json)의 실행 경로를 정한다.
//
//   node plugins/ruler/set-paths.js          → 실행 파일을 고정 복사본으로 만들고 거기를 가리킴(기본, 권장)
//   node plugins/ruler/set-paths.js --live   → 이 저장소 작업 폴더를 바로 가리킴(개발용: 고치면 바로 바뀜)
//
// 고정 복사본: <기본 폴더>/codex-runtime/<버전>-<내용 해시 8자리>/ 에 server/*.js, hooks/hook.js,
// plugins/ruler/hooks/codex-hook.js 를 같은 배치로 복사하고, 파일별 sha256을 runtime.json에 남긴다.
// 작업 폴더를 고쳐도 Codex가 실행하는 코드는 바뀌지 않는다. 새 버전을 쓰려면 이 스크립트를 다시 실행.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..', '..');
const live = process.argv.includes('--live');
const slash = (p) => p.replace(/\\/g, '/');

function runtimeDir() {
  const base = process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ruler')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ruler');
  const files = [
    ...fs.readdirSync(path.join(REPO, 'server')).filter((n) => n.endsWith('.js')).map((n) => path.join('server', n)),
    path.join('hooks', 'hook.js'),
    path.join('plugins', 'ruler', 'hooks', 'codex-hook.js'),
  ];
  const sums = {};
  const all = crypto.createHash('sha256');
  for (const f of files) {
    const buf = fs.readFileSync(path.join(REPO, f));
    sums[slash(f)] = crypto.createHash('sha256').update(buf).digest('hex');
    all.update(slash(f)).update(buf);
  }
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
  const dir = path.join(base, 'codex-runtime', `${version}-${all.digest('hex').slice(0, 8)}`);
  if (!fs.existsSync(path.join(dir, 'runtime.json'))) {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, 'runtime.json'), JSON.stringify({ version, from: slash(REPO), at: new Date().toISOString(), sha256: sums }, null, 2) + '\n');
  }
  return dir;
}

const ROOT = slash(live ? REPO : runtimeDir());
for (const f of ['.mcp.json', path.join('hooks', 'hooks.json')]) {
  const file = path.join(__dirname, f);
  const t = fs.readFileSync(file, 'utf8');
  // 자리표시자 또는 예전 위치(…/server/mcp.js, …/plugins/ruler/hooks/codex-hook.js 앞부분)를 새 위치로
  const out = t.split('<ruler-board 폴더>').join(ROOT)
    .replace(/"[^"]*?(\/server\/mcp\.js)"/g, (m, tail) => JSON.stringify(ROOT + tail))
    .replace(/node [^"]*?(\/plugins\/ruler\/hooks\/codex-hook\.js)/g, (m, tail) => 'node ' + ROOT + tail);
  fs.writeFileSync(file, out);
  console.log('맞춤:', path.relative(REPO, file), '→', ROOT);
}
if (!live) console.log('고정 복사본의 파일별 해시: ' + ROOT + '/runtime.json');
