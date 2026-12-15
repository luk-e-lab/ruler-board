// Codex 플러그인 실패 사례(채팅 구분·계정/프로젝트 분리·대화 보호 + 전달 순서). 임시 RULER_HOME·기본 폴더만 쓴다.
//  1. 미참여 채팅은 어떤 훅도 기록·알림 없음. 참여 채팅도 질문 본문 저장 안 함.
//  2. A만 요청 → 웹 승인 → B 훅을 먼저 돌려도 B는 비고, A에만 한 번. 표시 이름이 같아도 동일.
//  3. 같은 이름의 Claude 세션이 다른 프로젝트에서 같은 번호로 요청 → Codex는 못 받고, Claude는 Codex 것을 못 받음.
//  + 출력 실패 시 deliv 없이 재시도, 자동 알림 기본 꺼짐, MCP 공유·하위 에이전트는 전달 안 함, 요청 ID 조회.
'use strict';
const { spawn, spawnSync } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruler-codex-'));
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'ruler-codex-cfg-'));
const LOG = path.join(home, 'events', 'test.jsonl');
const base = { ...process.env, APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'test', RULER_NO_HTTP: '1' };
Object.assign(process.env, { APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'test' });   // 아래 store require가 실제 폴더를 보지 않게
const sha8 = (u) => require('crypto').createHash('sha1').update(u).digest('hex').slice(0, 8);
const AID = sha8('uuid-a');
for (const k of ['RULER_ACCOUNT', 'RULER_SESSION', 'RULER_SESSION_AUTO', 'RULER_AGENT', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_SESSION_ID', 'RULER_CODEX_NOTIFY', 'RULER_CODEX_PROMPT', 'RULER_HOOK_FAIL_OUTPUT']) delete base[k];
const SECRET = '비밀 질문 문구 시험값 0137 — 보드에 남으면 안 됨';
const logText = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '');
const lines = () => logText().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const delivs = () => lines().filter((e) => e.k === 'deliv');

// stdio MCP 하나(= Codex MCP 프로세스 하나)
const procs = [];
function mcp(env) {
  const cp = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')], { env: { ...base, ...env } });
  procs.push(cp);
  let buf = '', id = 0; const wait = {};
  cp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); wait[m.id](m); } });
  return (name, args) => new Promise((r) => { wait[++id] = (m) => r(m.result.content[0].text); cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
}
const CODEX_MCP = { RULER_ACCOUNT: 'codex', RULER_SESSION_AUTO: 'codex' };   // plugins/ruler/.mcp.json과 같은 값

function codexHook(input, env) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'plugins', 'ruler', 'hooks', 'codex-hook.js')], { env: { ...base, ...env }, input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0);
  return r.stdout;
}
const NOTIFY = { RULER_CODEX_NOTIFY: '1' };
// 요청 답 "A-xxxxxx 승인대기 (<프로젝트>)"에서 id. 번호는 요청 고유 키에서 만들어진다
const asked = (out, project) => { const m = /^(A-[0-9a-f]{12}) 승인대기 \((.+)\)$/.exec(out); assert.ok(m && m[2] === project, out); return m[1]; };
const post = (chat, extra) => ({ hook_event_name: 'PostToolUse', session_id: chat, tool_name: 'shell', tool_input: { command: 'ls' }, ...extra });
const prompt = (chat) => ({ hook_event_name: 'UserPromptSubmit', session_id: chat, prompt: SECRET });
// 채팅에서 ruler_bind를 부르고, 그 뒤 PostToolUse 훅이 결과를 받는 흐름
async function join(call, chat, project, agent) {
  const out = await call('ruler_bind', { project, agent });
  const m = /^ok \S+ \(Codex·(codex-[0-9a-f]{8})\)$/.exec(out);
  assert.ok(m, out);
  codexHook({ hook_event_name: 'PostToolUse', session_id: chat, tool_name: 'mcp__ruler__ruler_bind', tool_input: { project, agent }, tool_response: { content: [{ type: 'text', text: out }] } });
  return m[1];
}
// 웹 결정: HTTP를 쥔 프로세스(여기서는 Claude 세션 local_web)의 신원으로 a='user(web)'
function webDecide(p, id, ok, note) {
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).append(${JSON.stringify({ k: 'decide', p, id, ok, note, a: 'user(web)' })})`],
    { env: { ...base, CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: 'local_web' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
const claudeHook = (session) => spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'hook.js')],
  { env: { ...base, CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: session }, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }), encoding: 'utf8' }).stdout;

(async () => {
  // ---- 1. 대화 내용 보호 ----
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']) codexHook({ hook_event_name: ev, session_id: 'chat-B', prompt: SECRET, tool_name: 'shell', tool_input: {} }, NOTIFY);
  codexHook({ hook_event_name: 'UserPromptSubmit', prompt: SECRET }, NOTIFY);   // session_id 없음
  assert.equal(logText(), '', '미참여 채팅 훅이 보드에 기록함');

  const callA = mcp(CODEX_MCP), callB = mcp(CODEX_MCP);
  const keyA = await join(callA, 'chat-A', 'alpha', '디자이너');
  codexHook(prompt('chat-A'), NOTIFY);
  assert.ok(!logText().includes(SECRET.slice(0, 10)), '참여 채팅의 질문 본문이 저장됨');
  assert.ok(lines().some((e) => e.k === 'hook' && e.ev === 'UserPromptSubmit' && e.session === keyA && e.account === 'codex'), '참여 채팅 활동이 기록되지 않음');
  const nB = lines().length;
  codexHook(prompt('chat-B'), NOTIFY);
  assert.equal(lines().length, nB, '미참여 B가 기록함');
  console.log('codex 1 privacy ok');

  // ---- 2. 채팅별 승인 전달 (B도 같은 이름·같은 프로젝트로 참여) ----
  const keyB = await join(callB, 'chat-B', 'alpha', '디자이너');
  assert.notEqual(keyA, keyB);
  const a1 = asked(await callA('ruler_ask', { project: 'alpha', text: 'A가 묻는 것' }), 'alpha');
  webDecide('alpha', a1, true, '메모 내용은 알림에 들어가면 안 됨');
  assert.equal(codexHook(post('chat-A')), '', '자동 알림이 기본으로 켜져 있음');
  assert.equal(codexHook(post('chat-B'), NOTIFY), '', 'B가 A의 승인을 받음');
  assert.equal(codexHook(prompt('chat-B'), NOTIFY), '', 'B가 A의 승인을 받음(UserPromptSubmit)');
  assert.equal(codexHook(post('chat-C'), NOTIFY), '', '미참여 C가 승인을 받음');
  assert.equal(delivs().length, 0, 'B를 먼저 돌렸는데 전달 기록이 생김');
  assert.equal(codexHook(post('chat-A', { agent_id: 'sub-1' }), NOTIFY), '', '하위 에이전트가 승인을 소비함');
  const outA = codexHook(post('chat-A'), NOTIFY);
  assert.equal(JSON.parse(outA).hookSpecificOutput.additionalContext, `ruler: alpha ${a1} 승인됨`, 'A 알림 내용이 다름(메모 포함 금지)');
  assert.equal(codexHook(post('chat-A'), NOTIFY), '', 'A에 두 번 옴');
  assert.equal(delivs().length, 1);
  console.log('codex 2 per-chat ok');

  // ---- 3. 계정·프로젝트 분리 ----
  const callM = mcp({ CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: 'local_a1' });
  await callM('ruler_bind', { project: 'beta', agent: '디자이너' });
  const b1 = asked(await callM('ruler_ask', { project: 'beta', text: 'Claude가 묻는 것' }), 'beta');   // 다른 프로젝트
  webDecide('beta', b1, true, '');
  const a2 = asked(await callA('ruler_ask', { project: 'alpha', text: 'A 두 번째' }), 'alpha');
  webDecide('alpha', a2, false, '');
  // 표시 이름이 같은 Claude 세션: Codex의 alpha A2는 받지 않고, 자기 beta A1만 받는다
  const outM = claudeHook('local_a1');
  assert.ok(outM.includes(`ruler: beta ${b1} 승인됨`), outM);
  assert.doesNotMatch(outM, /alpha/, 'Claude가 같은 이름의 Codex 승인을 받음');
  // Codex A: beta A1(Claude 요청)은 받지 않고 alpha A2만
  const outA2 = JSON.parse(codexHook(post('chat-A'), NOTIFY)).hookSpecificOutput.additionalContext;
  assert.equal(outA2, `ruler: alpha ${a2} 거절됨`);
  assert.equal(codexHook(post('chat-B'), NOTIFY), '');
  // 승인 객체가 요청자 계정·세션을 보존(웹 결정 프로세스 local_web이 아님)
  const st = require(path.join(ROOT, 'server', 'store.js'));
  console.log('codex 3 account/project ok');

  // ---- 4. 출력 실패 → 재시도, 요청 ID 조회 ----
  const a3 = asked(await callA('ruler_ask', { project: 'alpha', text: 'A 세 번째' }), 'alpha');
  webDecide('alpha', a3, true, '사용자 메모');
  const before = delivs().length;
  assert.equal(codexHook(post('chat-A'), { ...NOTIFY, RULER_HOOK_FAIL_OUTPUT: '1' }), '');
  assert.equal(delivs().length, before, '출력 실패인데 전달 기록이 생김');
  assert.equal(JSON.parse(codexHook(post('chat-A'), NOTIFY)).hookSpecificOutput.additionalContext, `ruler: alpha ${a3} 승인됨`, '재시도에서 못 받음');
  assert.equal(delivs().length, before + 1);
  assert.match(await callA('ruler_status', { project: 'alpha', id: a3 }), new RegExp(`\\[alpha\\] ${a3} 승인됨[\\s\\S]*메모: 사용자 메모`));
  assert.match(await callA('ruler_status', { project: 'alpha', id: 'A9' }), /없음/);
  console.log('codex 4 retry/lookup ok');

  // ---- 5. MCP 하나를 두 채팅이 나눠 쓰면 자동 알림 안 함(조회로) ----
  const callS = mcp(CODEX_MCP);
  const k1 = await join(callS, 'chat-D', 'gamma', 'd');
  const k2 = await join(callS, 'chat-E', 'gamma', 'e');
  assert.equal(k1, k2);
  const g1 = asked(await callS('ruler_ask', { project: 'gamma', text: '누가?' }), 'gamma');
  webDecide('gamma', g1, true, '');
  assert.equal(codexHook(post('chat-D'), NOTIFY), '');
  assert.equal(codexHook(post('chat-E'), NOTIFY), '');
  console.log('codex 5 shared-mcp ok');

  // 요청자 보존 확인(리듀서)
  const S = st.reduce(lines());
  const ap = S.projects.alpha.approvals[0];
  assert.equal(ap.account, 'codex'); assert.equal(ap.session, keyA); assert.equal(ap.byAccount, AID);
  assert.equal(S.projects.beta.approvals[0].session, 'local_a1');

  procs.forEach((p) => p.kill()); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true });
  console.log('codex ok');
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); console.error('home:', home); process.exit(1); });
