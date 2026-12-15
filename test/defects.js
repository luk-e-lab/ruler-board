// 재검증에서 나온 실패 사례(P0-1~P0-4, 공백 프로젝트명, 실행 버전 고정, 1.2.1 재검증의 동시 요청·동시 연결·웹 결정 프로젝트·Codex 받은 일 조회)를 재현해 막혔는지 본다.
// 임시 기본 폴더·RULER_HOME만 쓴다.
'use strict';
const { spawn, spawnSync } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path'), assert = require('assert');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const home = tmp('ruler-def-'), cfg = tmp('ruler-def-cfg-');
fs.mkdirSync(path.join(cfg, 'ruler'));
fs.writeFileSync(path.join(cfg, 'ruler', 'config.json'), JSON.stringify({ accounts: { 'uuid-a': 'A', 'uuid-b': 'B', codex: 'C' } }));
const base = { ...process.env, APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'test', RULER_NO_HTTP: '1' };
for (const k of ['RULER_ACCOUNT', 'RULER_SESSION', 'RULER_SESSION_AUTO', 'RULER_AGENT', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_SESSION_ID', 'RULER_CODEX_NOTIFY', 'RULER_CODEX_PROMPT', 'RULER_HOOK_FAIL_OUTPUT']) delete base[k];
const LOG = path.join(home, 'events', 'test.jsonl');
const linkOf = (chat) => { let p = null; for (const l of (fs.existsSync(path.join(home, 'codex-links.jsonl')) ? fs.readFileSync(path.join(home, 'codex-links.jsonl'), 'utf8') : '').split('\n')) { if (!l) continue; const e = JSON.parse(l); if (e.chat === chat) p = e; } return p; };
const lines = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const idOf = (s) => (/\b([AH]-[0-9a-f]{6,12})\b/.exec(s) || [])[1];   // 답에서 요청 id
const procs = [];
function mcp(env) {
  const cp = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  procs.push(cp);
  let buf = '', id = 0; const wait = {};
  cp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); wait[m.id](m); } });
  return (name, args) => new Promise((r) => { wait[++id] = (m) => r(m.result.content[0].text); cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
}
const claude = (uuid, host) => ({ CLAUDE_CODE_ACCOUNT_UUID: uuid, CLAUDE_CODE_HOST_SESSION_ID: host });
function hook(env) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'hook.js')], { env: { ...base, ...env }, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }), encoding: 'utf8' });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
function webDecide(p, id, ok) {
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).append(${JSON.stringify({ k: 'decide', p, id, ok, note: '메모', a: 'user(web)' })})`],
    { env: { ...base, ...claude('uuid-a', 'local_web') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
const CODEX = { RULER_ACCOUNT: 'codex', RULER_SESSION_AUTO: 'codex' };
function codexHook(input, extra) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'plugins', 'ruler', 'hooks', 'codex-hook.js')], { env: { ...base, RULER_CODEX_NOTIFY: '1', ...extra }, input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
const post = (chat, extra) => ({ hook_event_name: 'PostToolUse', session_id: chat, tool_name: 'shell', tool_input: {}, ...extra });
async function join(call, chat, project, agent, extra) {
  const out = await call('ruler_bind', { project, agent });
  codexHook({ hook_event_name: 'PostToolUse', session_id: chat, tool_name: 'mcp__ruler__ruler_bind', tool_input: { project, agent }, tool_response: { content: [{ type: 'text', text: out }] }, ...extra });
  return (/(codex-[0-9a-f]{8})/.exec(out) || [])[1];
}

(async () => {
  // ---- P0-1: 같은 프로젝트에 계정 A·B의 같은 이름 세션 → 이름만으로 보내면 아무도 안 받음(등록 순서와 무관) ----
  for (const [first, second, tag] of [['uuid-a', 'uuid-b', 'p1'], ['uuid-b', 'uuid-a', 'p1r']]) {
    const s1 = mcp(claude(first, `local_${tag}-1`)), s2 = mcp(claude(second, `local_${tag}-2`)), snd = mcp(claude('uuid-a', `local_${tag}-snd`));
    await s1('ruler_bind', { project: tag, agent: 'worker' });
    await s2('ruler_bind', { project: tag, agent: 'worker' });
    await snd('ruler_bind', { project: tag, agent: 'boss' });
    assert.match(await snd('ruler_handoff', { to: 'worker', note: 'x' }), /전달 보류: 같은 이름 세션 2개/);
    assert.match(await snd('ruler_ask', { to: 'worker', text: 'q' }), /전달 보류: 같은 이름 세션 2개/);
    assert.equal(hook(claude(first, `local_${tag}-1`)), '', `${tag}: 먼저 등록한 쪽이 받음`);
    assert.equal(hook(claude(second, `local_${tag}-2`)), '', `${tag}: 나중 등록한 쪽이 받음`);
    // 계정을 주면 그 계정의 하나로 정해져 전달
    assert.match(await snd('ruler_handoff', { to: 'worker', to_account: 'B', note: 'B에게' }), /→ B local_/);
    const gotB = hook(claude('uuid-b', first === 'uuid-b' ? `local_${tag}-1` : `local_${tag}-2`));
    assert.match(gotB, /받은 일 ← A boss: B에게/);
  }
  // 나중 전달(to_account) + 같은 이름이 다른 계정에만 있음 → 보류
  {
    const a = mcp(claude('uuid-a', 'local_p1b-a')), snd = mcp(claude('uuid-a', 'local_p1b-s'));
    await a('ruler_bind', { project: 'p1b', agent: 'solo' });
    await snd('ruler_bind', { project: 'p1b', agent: 'boss' });
    assert.match(await snd('ruler_handoff', { to: 'solo', to_account: 'B', note: 'x' }), /전달 보류: 'solo'는 다른 계정에만 있음/);
    assert.equal(hook(claude('uuid-a', 'local_p1b-a')), '');
  }
  console.log('P0-1 ok');

  // ---- P0-4: Claude 쪽 결정 수신 범위 ----
  {
    // (a) 같은 세션 id, 다른 계정 → 결정을 못 받음
    const a = mcp(claude('uuid-a', 'local_same'));
    await a('ruler_bind', { project: 'p4', agent: 'req' });
    const q4 = idOf(await a('ruler_ask', { project: 'p4', text: 'a가 요청' }));
    webDecide('p4', q4, true);
    assert.equal(hook(claude('uuid-b', 'local_same')), '', '같은 세션 id의 다른 계정이 받음');
    assert.match(hook(claude('uuid-a', 'local_same')), new RegExp(`ruler: p4 ${q4} 승인됨 — 메모`));
    // (b) 다른 프로젝트로 다시 bind하면 이전 프로젝트 결정은 안 받음
    const r = mcp(claude('uuid-a', 'local_rebind'));
    await r('ruler_bind', { project: 'p4b', agent: 'r' });
    const q4b = idOf(await r('ruler_ask', { project: 'p4b', text: '옛 프로젝트 요청' }));
    await r('ruler_bind', { project: 'p4c', agent: 'r' });
    webDecide('p4b', q4b, true);
    assert.equal(hook(claude('uuid-a', 'local_rebind')), '', '다시 bind한 세션이 이전 프로젝트 결정을 받음');
    // (c) proc- 요청(세션 id 없음)은 같은 계정·프로젝트의 다른 세션이 가져가지 않음
    const p = mcp({ CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a' });
    const q4d = idOf(await p('ruler_ask', { project: 'p4d', text: 'proc 요청' }));
    assert.ok(lines().some((e) => e.k === 'ask' && e.p === 'p4d' && /^proc-/.test(e.session)));
    const other = mcp(claude('uuid-a', 'local_p4d-other'));
    await other('ruler_bind', { project: 'p4d', agent: 'o' });
    webDecide('p4d', q4d, true);
    assert.equal(hook(claude('uuid-a', 'local_p4d-other')), '', 'proc- 요청을 다른 세션이 가져감');
    assert.match(await p('ruler_status', { project: 'p4d', id: q4d }), new RegExp(`${q4d} 승인됨`));   // 조회로는 보임
  }
  console.log('P0-4 ok');

  // ---- P0-2: 하위 에이전트의 ruler_bind가 미참여 부모 채팅을 참여시키지 않음 ----
  {
    const call = mcp(CODEX);
    const n0 = lines().length;
    await join(call, 'chat-parent', 'p2', 'sub', { agent_id: 'sub-1' });
    codexHook(post('chat-parent'));
    codexHook({ hook_event_name: 'UserPromptSubmit', session_id: 'chat-parent', prompt: 'x' });
    assert.ok(!lines().slice(n0).some((e) => e.k === 'hook'), '하위 에이전트 bind로 부모 채팅 활동이 기록됨');
    webDecide('p2', idOf(await call('ruler_ask', { project: 'p2', text: '하위 에이전트 요청' })), true);
    assert.equal(codexHook(post('chat-parent')), '', '부모가 하위 에이전트 승인을 받음');
  }
  console.log('P0-2 ok');

  // ---- P0-3: 공유했던 MCP 키 — B가 새 MCP로 옮긴 뒤에도 A는 옛 공유 키의 승인을 못 받음 ----
  {
    const shared = mcp(CODEX), fresh = mcp(CODEX);
    const k = await join(shared, 'chat-A', 'p3', 'a');
    assert.equal(await join(shared, 'chat-B', 'p3', 'b'), k);
    const q3 = idOf(await shared('ruler_ask', { project: 'p3', text: 'B가 공유 키로 요청' }));
    await join(fresh, 'chat-B', 'p3', 'b');                 // B는 새 MCP로
    webDecide('p3', q3, true);
    assert.equal(codexHook(post('chat-A')), '', '남은 A가 B의 승인을 받음');
    // 처음부터 혼자 쓴 키는 그대로 받음
    const solo = mcp(CODEX);
    await join(solo, 'chat-C', 'p3', 'c');
    const q3c = idOf(await solo('ruler_ask', { project: 'p3', text: 'C 요청' }));
    webDecide('p3', q3c, true);
    assert.equal(codexHook(post('chat-C')), `ruler: p3 ${q3c} 승인됨`);
  }
  console.log('P0-3 ok');

  // ---- 공백이 있는 프로젝트명 ----
  {
    const call = mcp(CODEX);
    await join(call, 'chat-S', 'alpha beta', 's');
    assert.equal(linkOf('chat-S').p, 'alpha beta');
    const qs = idOf(await call('ruler_ask', { project: 'alpha beta', text: '공백' }));
    webDecide('alpha beta', qs, false);
    assert.equal(codexHook(post('chat-S')), `ruler: alpha beta ${qs} 거절됨`);
    // project를 안 주고 큰 눈금만 준 bind: 답의 "<프로젝트> <큰 눈금>"에서 프로젝트만
    const call2 = mcp({ ...CODEX, CLAUDE_PROJECT_DIR: path.join(os.tmpdir(), 'gamma delta') });
    const out = await call2('ruler_bind', { major: 'M1' });
    codexHook({ hook_event_name: 'PostToolUse', session_id: 'chat-T', tool_name: 'mcp__ruler__ruler_bind', tool_input: { major: 'M1' }, tool_response: { content: [{ type: 'text', text: out }] } });
    assert.equal(linkOf('chat-T').p, 'gamma delta');
  }
  console.log('space ok');

  // ---- R10: 실행 버전 고정(set-paths.js) — 작업 폴더를 고쳐도 Codex 실행 코드는 그대로 ----
  {
    const copy = tmp('ruler-def-repo-');
    for (const d of ['server', 'hooks', 'plugins']) fs.cpSync(path.join(ROOT, d), path.join(copy, d), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(copy, 'package.json'));
    const run = (args) => spawnSync(process.execPath, [path.join(copy, 'plugins', 'ruler', 'set-paths.js'), ...args], { env: base, encoding: 'utf8' });
    assert.equal(run([]).status, 0);
    const mcpCfg = JSON.parse(fs.readFileSync(path.join(copy, 'plugins', 'ruler', '.mcp.json'), 'utf8'));
    const target = mcpCfg.mcpServers.ruler.args[0];
    assert.match(target, /codex-runtime\/\d+\.\d+\.\d+-[0-9a-f]{8}\/server\/mcp\.js$/);
    const rt = path.join(path.dirname(path.dirname(target)), 'runtime.json');
    const man = JSON.parse(fs.readFileSync(rt, 'utf8'));
    assert.ok(man.sha256['server/store.js'] && man.sha256['plugins/ruler/hooks/codex-hook.js']);
    const hooksCfg = fs.readFileSync(path.join(copy, 'plugins', 'ruler', 'hooks', 'hooks.json'), 'utf8');
    assert.ok(hooksCfg.includes(path.dirname(path.dirname(target)).replace(/\\/g, '/')) && !hooksCfg.includes('<ruler-board'));
    const before = fs.readFileSync(target, 'utf8');
    fs.appendFileSync(path.join(copy, 'server', 'mcp.js'), '\n// 작업 폴더 수정\n');
    assert.equal(fs.readFileSync(target, 'utf8'), before, '작업 폴더 수정이 실행 복사본에 번짐');
    assert.equal(run([]).status, 0);   // 다시 실행하면 새 해시 폴더로
    assert.notEqual(JSON.parse(fs.readFileSync(path.join(copy, 'plugins', 'ruler', '.mcp.json'), 'utf8')).mcpServers.ruler.args[0], target);
    assert.equal(run(['--live']).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(copy, 'plugins', 'ruler', '.mcp.json'), 'utf8')).mcpServers.ruler.args[0], copy.replace(/\\/g, '/') + '/server/mcp.js');
    fs.rmSync(copy, { recursive: true, force: true });
  }
  console.log('pin ok');

  // ---- 1.2.1 재검증 ①: 동시 승인 요청 — 각자 자기 번호를 받고, 결정은 그 요청에 ----
  {
    const calls = [1, 2, 3, 4, 5].map((i) => mcp(claude('uuid-a', 'local_c' + i)));
    const outs = await Promise.all(calls.map((c, i) => c('ruler_ask', { project: 'conc', text: '요청 ' + (i + 1) })));
    const ids = outs.map((o) => /^(A-[0-9a-f]{12}) /.exec(o)[1]);
    assert.equal(new Set(ids).size, 5, '동시 요청이 같은 번호를 받음: ' + outs.join(' | '));
    for (let i = 0; i < 5; i++) assert.ok((await calls[i]('ruler_status', { project: 'conc', id: ids[i] })).endsWith('요청: 요청 ' + (i + 1)), '조회한 번호가 자기 요청이 아님');
    // 웹이 rid로 결정하면 번호가 틀려도 그 요청에
    const st = JSON.parse(spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).state().projects.conc.approvals))`], { env: base, encoding: 'utf8' }).stdout);
    const target = st.find((a) => a.text === '요청 3');
    assert.ok(target.rid);
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).append(${JSON.stringify({ k: 'decide', p: 'conc', id: 'A999', rid: target.rid, ok: true, a: 'user(web)' })})`], { env: { ...base, ...claude('uuid-a', 'local_web') } });
    assert.equal(r.status, 0);
    assert.match(await calls[2]('ruler_status', { project: 'conc', id: ids[2] }), /승인됨/);
    assert.match(hook(claude('uuid-a', 'local_c3')), new RegExp('conc ' + ids[2] + ' 승인됨'));
    for (const i of [0, 1, 3, 4]) assert.equal(hook(claude('uuid-a', 'local_c' + (i + 1))), '');
    assert.equal(await calls[0]('ruler_decide', { project: 'conc', id: ids[3], ok: false }), 'ok ' + ids[3] + ' 거절 — 요청 4');
  }
  console.log('concurrent ask ok');

  // ---- ②: 독립 MCP 두 개를 동시에 연결 — 연결 정보가 둘 다 남음(4회) ----
  for (let round = 0; round < 4; round++) {
    const c1 = mcp(CODEX), c2 = mcp(CODEX);
    const [o1, o2] = await Promise.all([c1('ruler_bind', { project: 'cl', agent: 'x' }), c2('ruler_bind', { project: 'cl', agent: 'y' })]);
    const run = (chat, out) => new Promise((res) => {
      const cp = spawn(process.execPath, [path.join(ROOT, 'plugins', 'ruler', 'hooks', 'codex-hook.js')], { env: base });
      cp.on('exit', res);
      cp.stdin.end(JSON.stringify({ hook_event_name: 'PostToolUse', session_id: chat, tool_name: 'mcp__ruler__ruler_bind', tool_input: { project: 'cl' }, tool_response: { content: [{ type: 'text', text: out }] } }));
    });
    await Promise.all([run('cc1-' + round, o1), run('cc2-' + round, o2)]);
    assert.ok(linkOf('cc1-' + round) && linkOf('cc2-' + round), '동시 연결에서 연결 정보 유실 ' + round);
  }
  console.log('concurrent link ok');

  // ---- ③: 웹 결정을 기록한 세션(진행판을 쥔 세션)이 다른 프로젝트의 일·질문·결정을 받지 않음 ----
  {
    const web = mcp(claude('uuid-a', 'local_webhold'));
    await web('ruler_bind', { project: 'home', agent: 'w' });
    const other = mcp(claude('uuid-b', 'local_oth'));
    await other('ruler_bind', { project: 'away', agent: 'o' });
    await other('ruler_handoff', { project: 'away', to: 'w', to_account: 'A', note: '다른 프로젝트 일' });
    await other('ruler_ask', { project: 'away', to: 'w', to_account: 'A', text: '다른 프로젝트 질문' });
    const qa = idOf(await other('ruler_ask', { project: 'away', text: '사용자에게' }));
    const rr = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).append(${JSON.stringify({ k: 'decide', p: 'away', id: qa, ok: true, note: '비밀 메모', a: 'user(web)' })})`], { env: { ...base, ...claude('uuid-a', 'local_webhold') } });
    assert.equal(rr.status, 0);
    assert.equal(hook(claude('uuid-a', 'local_webhold')), '', '웹 결정을 기록한 세션이 다른 프로젝트 것을 받음');
  }
  console.log('web-decide project ok');

  // ---- ④: 새 Codex 세션이 받은 일 H#을 조회할 수 있음 ----
  {
    const cx = mcp(CODEX);
    await join(cx, 'chat-H', 'hp', 'designer');
    const boss = mcp(claude('uuid-a', 'local_hp-boss'));
    await boss('ruler_bind', { project: 'hp', agent: 'boss' });
    const sent = await boss('ruler_handoff', { project: 'hp', to: 'designer', note: '원화 3장' });
    assert.match(sent, /^ok H-[0-9a-f]{12} \(hp\) → C codex-/);
    const hid = idOf(sent);
    assert.match(await cx('ruler_status', { project: 'hp', id: hid }), /\[hp\] H-[0-9a-f]{12} 넘긴 일 A boss → C designer[\s\S]*이 세션 앞[\s\S]*메모: 원화 3장/);
    assert.match(await cx('ruler_status', { inbox: true }), /\[hp\] H-[0-9a-f]{12} 받은 일 ← A boss: 원화 3장/);
    assert.match(await boss('ruler_status', { inbox: true }), /받은 일·질문 없음/);
  }
  console.log('codex inbox ok');

  procs.forEach((p) => p.kill());
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true });
  console.log('defects ok');
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); console.error('home:', home); process.exit(1); });
