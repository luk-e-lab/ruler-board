// 계정 사이 전달 시험(ruler-board lite): A 세션이 ruler_handoff·ruler_ask로 넘긴 일을 같은 PC의 B 세션이 훅에서 한 번 받는다.
// R3: 받는 쪽은 프로젝트 + 계정 + 세션으로 정한다. 같은 이름이 다른 프로젝트·다른 계정에 있어도 섞이지 않는다.
'use strict';
const { spawn, spawnSync } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruler-cross-'));
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'ruler-cross-cfg-'));   // 기본 폴더(%APPDATA%\ruler) 대신
fs.mkdirSync(path.join(cfg, 'ruler'));
fs.writeFileSync(path.join(cfg, 'ruler', 'config.json'), JSON.stringify({ accounts: { 'uuid-a': ['A', 'first'], 'uuid-b': 'B', codex: 'C' } }));   // 표시 별명 + 다른 이름, UUID 아닌 계정(codex)
const base = { ...process.env, APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'test', RULER_NO_HTTP: '1' };
for (const k of ['RULER_ACCOUNT', 'RULER_SESSION', 'RULER_SESSION_AUTO', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_SESSION_ID']) delete base[k];

const ENV = {
  max: { CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: 'local_max-mgr' },
  team: { CLAUDE_CODE_ACCOUNT_UUID: 'uuid-b', CLAUDE_CODE_HOST_SESSION_ID: 'local_team-w1' },
  team2: { CLAUDE_CODE_ACCOUNT_UUID: 'uuid-b', CLAUDE_CODE_HOST_SESSION_ID: 'local_team-w2' },
  teamOther: { CLAUDE_CODE_ACCOUNT_UUID: 'uuid-b', CLAUDE_CODE_HOST_SESSION_ID: 'local_team-other' },
  maxWorker: { CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: 'local_max-worker' },
};

const idOf = (s) => (/\b([AH]-[0-9a-f]{6,12})\b/.exec(s) || [])[1];   // 답에서 요청 id(요청 고유 키에서 만든 것)
const procs = [];
function server(who) {
  const cp = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')], { env: { ...base, ...ENV[who] }, stdio: ['pipe', 'pipe', 'ignore'] });
  procs.push(cp);
  let buf = '', id = 0; const wait = {};
  cp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); wait[m.id](m); } });
  const rpc = (method, params) => new Promise((r) => { wait[++id] = r; cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const tool = async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { text: r.content[0].text, err: r.isError }; };
  return { tool, t: async (n, a) => { const r = await tool(n, a); assert.ok(!r.err, n + ': ' + r.text); return r.text; } };
}
// 받는 쪽 훅 한 번 돌리기 → 모델에 들어갈 줄(additionalContext)
function hook(who) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'hook.js')], {
    env: { ...base, ...ENV[who] }, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {} }), encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}

(async () => {
  const max = server('max'), team = server('team'), team2 = server('team2'), other = server('teamOther'), maxW = server('maxWorker');
  await max.t('ruler_bind', { project: 'prom', agent: 'manager' });
  await team.t('ruler_bind', { project: 'prom', agent: 'problem' });
  await other.t('ruler_bind', { project: 'elsewhere', agent: 'problem' });   // 같은 이름, 다른 프로젝트
  await maxW.t('ruler_bind', { project: 'prom', agent: 'blender' });

  // 1. 일 넘기기: 이름만 주면 같은 프로젝트에 bind한 세션으로 풀림 → B 세션만 한 번 받음
  const h1 = await max.t('ruler_handoff', { to: 'problem', note: '렌더 확인 부탁' });
  assert.match(h1, /^ok H-[0-9a-f]{12} \(prom\) → B local_team-w1$/, h1);
  assert.equal(hook('max'), '');                       // 보낸 쪽은 안 받음
  assert.equal(hook('teamOther'), '');                 // 같은 이름, 다른 프로젝트 → 안 받음
  assert.equal(hook('maxWorker'), '');                 // 같은 프로젝트, 다른 계정·이름 → 안 받음
  const got = hook('team');
  assert.match(got, /ruler: prom H-[0-9a-f]{12} 받은 일 ← A manager: 렌더 확인 부탁/, got);
  assert.equal(hook('team'), '');                      // 한 번만

  // 2. 질문: A가 B 세션에 묻기 → B이 받아 답 → A(요청 세션)만 결과를 받음
  const q = await max.t('ruler_ask', { text: '오늘 끝나나?', to: 'problem' });
  assert.match(q, /^A-[0-9a-f]{12} 승인대기 \(prom\) → B local_team-w1$/, q);
  const qin = hook('team');
  assert.match(qin, /ruler: prom A-[0-9a-f]{12} 질문 ← A manager: 오늘 끝나나\? — 답: ruler_decide/, qin);
  assert.equal(hook('team'), '');
  assert.equal(hook('max'), '');                       // 아직 답 전
  await team.t('ruler_decide', { project: 'prom', id: idOf(q), ok: true, note: '저녁까지' });
  assert.equal(hook('maxWorker'), '');                 // 같은 계정이지만 요청 세션이 아님
  assert.equal(hook('team'), '');                      // 답한 쪽은 결과를 다시 받지 않음
  const ans = hook('max');
  assert.match(ans, /ruler: prom A-[0-9a-f]{12} 승인됨 \(B problem\) — 저녁까지/, ans);
  assert.equal(hook('max'), '');

  // 3. 같은 이름 세션이 둘 → 이름만으로는 아무도 안 받음, to_session으로 지정하면 그 세션만
  await team2.t('ruler_bind', { project: 'prom', agent: 'problem' });
  const amb = await max.t('ruler_handoff', { to: 'problem', note: '둘 중 누구?' });
  assert.match(amb, /^ok H-[0-9a-f]{12} \(prom\) \(전달 보류: 같은 이름 세션 2개/, amb);
  assert.equal(hook('team'), ''); assert.equal(hook('team2'), '');
  const pin = await max.t('ruler_handoff', { to: 'problem', to_session: 'local_team-w2', note: '너에게' });
  assert.match(pin, /^ok H-[0-9a-f]{12} \(prom\) → B local_team-w2$/, pin);
  assert.equal(hook('team'), '');
  assert.match(hook('team2'), /prom H-[0-9a-f]{12} 받은 일 ← A manager: 너에게/);

  // 4. 아직 bind 안 한 이름 + to_account → 상대가 그 이름으로 bind하면 그때 전달
  const late = await max.t('ruler_handoff', { to: 'codex-review', to_account: 'b', note: '나중에 bind' });
  assert.match(late, /^ok H-[0-9a-f]{12} \(prom\) → B \(아직 그 이름의 세션 없음/, late);
  const missing = await max.t('ruler_handoff', { to: 'nobody', note: 'x' });   // 화살표만, 전달 없음
  assert.match(missing, /^ok H-[0-9a-f]{12} \(prom\) \(전달 없음/, missing);
  await other.t('ruler_bind', { project: 'prom', agent: 'codex-review' });   // 프로젝트를 옮겨 bind
  assert.match(hook('teamOther'), /prom H-[0-9a-f]{12} 받은 일 ← A manager: 나중에 bind/);

  // 5. 사용자에게 묻는 질문(to 없음)은 예전처럼 웹 결정만 요청 세션에 전달(에이전트에게는 안 감)
  assert.match(await max.t('ruler_ask', { text: '사용자 승인' }), /^A-[0-9a-f]{12} 승인대기 \(prom\)$/);
  assert.equal(hook('team'), '');

  // 6. 별명: 다른 이름('first')으로 to_account, UUID가 아닌 계정(codex)에도 별명이 붙음
  const viaAka = await team.t('ruler_handoff', { to: 'manager', to_account: 'first', note: '다른 이름으로' });
  assert.match(viaAka, /^ok H-[0-9a-f]{12} \(prom\) → A local_max-mgr$/, viaAka);
  assert.match(hook('max'), /prom H-[0-9a-f]{12} 받은 일 ← B problem: 다른 이름으로/);
  const st = require('child_process').spawnSync(process.execPath, ['-e', "const s=require(process.argv[1]);console.log(s.accountName('codex'), s.accountNames(s.shortId('uuid-a')).join(','))", path.join(ROOT, 'server', 'store.js')], { env: base, encoding: 'utf8' });
  assert.equal(st.stdout.trim(), 'C A,first', st.stderr);

  // 모든 줄에 account·session
  const lines = fs.readFileSync(path.join(home, 'events', 'test.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const sha8 = (u) => require('crypto').createHash('sha1').update(u).digest('hex').slice(0, 8);
  for (const e of lines) { assert.ok([sha8('uuid-a'), sha8('uuid-b')].includes(e.account), JSON.stringify(e)); assert.match(e.session, /^local_/); }
  assert.deepEqual(lines.filter((e) => e.k === 'deliv').map((e) => e.p + '/' + e.id), [h1, q + ':to', q, pin, late, viaAka].map((s) => 'prom/' + (s.endsWith(':to') ? idOf(s) + ':to' : idOf(s))));

  for (const cp of procs) cp.kill();
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true });
  console.log('cross-account ok');
})().catch((e) => { console.error(e); for (const cp of procs) cp.kill(); process.exit(1); });
