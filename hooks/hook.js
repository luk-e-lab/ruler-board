#!/usr/bin/env node
// Claude Code 훅 진입점. 모델 토큰 없이 이벤트를 이 PC의 로그 조각에 한 줄씩 쌓는다. 항상 exit 0.
// account·session·pc는 store.append가 채운다. 앱이 세션 id를 환경으로 안 주면 훅 입력의 session_id를 쓴다.
'use strict';
const fs = require('fs');
const path = require('path');

const cut = (s, n) => (s == null ? '' : String(s).replace(/\s+/g, ' ').slice(0, n));

// opts.prompt === false: 질문 본문을 남기지 않는다(Codex 기본)
function events(h, opts) {
  opts = opts || {};
  const ev = h.hook_event_name;
  const tool = h.tool_name || '';
  const inp = h.tool_input || {};
  if (ev === 'SessionStart') return [{ k: 'hook', ev, info: `${h.source || ''} ${path.basename(h.cwd || '')}`.trim(), cwd: h.cwd || undefined, notable: true }];
  if (ev === 'UserPromptSubmit') return [{ k: 'hook', ev, info: opts.prompt === false ? '질문' : cut(h.prompt, 60), notable: true }];
  if (ev === 'Stop' || ev === 'SubagentStop') return [{ k: 'hook', ev, info: ev === 'Stop' ? '턴 종료' : '서브에이전트 종료', notable: true }];
  if (ev !== 'PostToolUse') return [{ k: 'hook', ev, tool: tool || undefined, notable: true }];

  if (/^mcp__.*ruler.*__ruler_/.test(tool)) return []; // 서버가 이미 기록
  if (tool === 'TodoWrite') return [{ k: 'hplan', items: (inp.todos || []).map((x) => ({ title: cut(x.content, 80), st: x.status })) }];
  if (/update_plan$/.test(tool)) {
    if (Array.isArray(inp.items)) return [{ k: 'hplan', items: inp.items.map((x) => ({ title: cut(x.content, 80), st: x.status })) }];
    return [{ k: 'hplan', advance: !!inp.advance, done: inp.done, start: inp.start }];
  }
  if (/wrap_up$/.test(tool)) return [{ k: 'hplan', wrap: true }];
  if (tool === 'SendMessage') return [{ k: 'handoff', to: cut(inp.to, 60), via: 'message', note: cut(inp.message, 60) }];
  if (/start_session$/.test(tool)) {
    const r = JSON.stringify(h.tool_response || '');
    const id = (/(local_[0-9a-f]{8}-[0-9a-f-]{27})/.exec(r) || [])[1];
    return [{ k: 'handoff', to: id || cut(inp.name || inp.title || 'new-session', 40), via: 'session', note: cut(inp.title, 60) }];
  }
  if (tool === 'Agent' || tool === 'Task') return [{ k: 'handoff', to: 'sub:' + cut(inp.subagent_type || inp.description, 24), via: 'agent', note: cut(inp.description, 60) }];
  return [{ k: 'hook', ev, tool }]; // 마지막 활동 표시만(피드에는 안 띄움)
}

// ---------- 전달(훅 출력 additionalContext, 받는 세션에 한 번) ----------
// 순서: 잠금(같은 것을 두 훅이 동시에 내보내지 않게) → 출력 → deliv 기록 → 잠금 해제.
// 출력이 실패하면 deliv를 남기지 않고 잠금을 풀어 다음 훅이 다시 보낸다. deliv id: 결정 A#, 받은 질문 A#:to, 받은 일 H#
const STALE_MS = 60 * 1000;   // 출력 뒤 deliv를 남기기 전에 죽은 훅의 잠금은 1분 뒤 다시 시도(유실보다 중복)
const keyOf = (p, id) => p + '/' + id;
function lockFile(store, k) { return path.join(store.HOME, 'deliv-lock', encodeURIComponent(k).replace(/%/g, '_')); }
function lock(store, k) {
  const f = lockFile(store, k);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { fs.closeSync(fs.openSync(f, 'wx')); return true; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(f).mtimeMs < STALE_MS) return false; fs.unlinkSync(f); } catch { return false; }
    }
  }
  return false;
}
const unlock = (store, k) => { try { fs.unlinkSync(lockFile(store, k)); } catch {} };
const deliveredKeys = (store) => new Set(store.readEvents().filter((e) => e.k === 'deliv').map((e) => keyOf(e.p, e.id)));

// items: [{ p, id, line }]. 내보낸 건수를 돌려준다.
function deliverItems(store, evName, items) {
  if (evName !== 'PostToolUse' && evName !== 'UserPromptSubmit') return 0;
  let done = deliveredKeys(store);
  const mine = items.filter((x) => !done.has(keyOf(x.p, x.id)) && lock(store, keyOf(x.p, x.id)));
  if (!mine.length) return 0;
  done = deliveredKeys(store);   // 잠금을 얻는 사이 다른 훅이 끝냈을 수 있다
  const out = mine.filter((x) => { if (done.has(keyOf(x.p, x.id))) { unlock(store, keyOf(x.p, x.id)); return false; } return true; });
  if (!out.length) return 0;
  try {
    if (process.env.RULER_HOOK_FAIL_OUTPUT === '1') throw new Error('시험용 출력 실패');
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: evName, additionalContext: out.map((x) => x.line).join('\n') } }));
  } catch (e) {
    for (const x of out) unlock(store, keyOf(x.p, x.id));
    throw e;
  }
  for (const x of out) { store.append({ k: 'deliv', p: x.p, id: x.id }); unlock(store, keyOf(x.p, x.id)); }
  return out.length;
}

// 결정 전달(웹의 사용자 결정, 또는 다른 에이전트에게 물은 질문의 답). pick(P, a): 이 수신자 것인지. fmt(P, a): 한 줄. (Codex 어댑터가 씀)
function deliver(store, evName, pick, fmt) {
  if (evName !== 'PostToolUse' && evName !== 'UserPromptSubmit') return 0;
  const items = [];
  for (const P of Object.values(store.state().projects)) for (const a of P.approvals)
    if (a.st !== 'pending' && (a.by === 'user(web)' || a.to) && pick(P, a)) items.push({ p: P.id, id: a.id, line: fmt(P, a) });
  return deliverItems(store, evName, items);
}

// 이 세션이 받는 쪽인지: 프로젝트 + 계정 + 세션. 세션이 안 적혀 있으면 이름(계정 이름이면 계정 전체)이
// 그 프로젝트·계정에서 세션 하나로만 정해질 때 그 세션.
function addressedTo(S, P, x, me) {
  if (!x.toAccount || x.toAccount !== me.account) return false;
  if (x.session && x.session === me.session) return false;   // 보낸 세션 자신은 아님
  const mine = S.sessions[me.session];
  const inP = (s) => s.project === P.id || s.lastP === P.id;   // bind한 프로젝트, 또는 마지막으로 기록한 프로젝트
  if (!mine || !inP(mine)) return false;
  if (x.toSession) return x.toSession === me.session;
  const cands = Object.values(S.sessions).filter((s) => inP(s) && s.account === x.toAccount && s.id !== x.session
    && (x.to === x.toAccount || (s.agent || S.alias(s.id)) === x.to));
  return cands.length === 1 && cands[0].id === me.session;
}

// Claude 세션: ① 내가 요청한 것의 결정 ② 나에게 온 질문 ③ 나에게 넘어온 일. 같은 PC의 다른 계정 사이에서도.
function deliverClaude(store, evName) {
  if (evName !== 'PostToolUse' && evName !== 'UserPromptSubmit') return 0;
  const me = store.identity();
  const S = store.state();
  const here = (S.sessions[me.session] || {}).project;
  // 서버가 세션 id를 못 받은 경우(proc-…): 같은 계정·같은 프로젝트 요청을 이 세션 것으로 본다
  const mineReq = (a, P) => a.session === me.session || (/^proc-/.test(a.session || '') && a.account === me.account && P.id === here);
  const who = (x) => `${store.accountName(x.account || '?')} ${x.agent || x.from || '?'}`;
  const items = [];
  for (const P of Object.values(S.projects)) {
    for (const a of P.approvals) {
      if (a.st !== 'pending' && (a.by === 'user(web)' || a.to) && mineReq(a, P))
        items.push({ p: P.id, id: a.id, line: `ruler: ${P.id} ${a.id} ${a.st === 'ok' ? '승인됨' : '거절됨'}${a.to ? ` (${store.accountName(a.byAccount || '?')} ${a.by})` : ''}${a.note ? ' — ' + a.note : ''}` });
      if (a.st === 'pending' && a.to && addressedTo(S, P, a, me))
        items.push({ p: P.id, id: a.id + ':to', line: `ruler: ${P.id} ${a.id} 질문 ← ${who(a)}: ${a.text} — 답: ruler_decide({project:"${P.id}", id:"${a.id}", ok, note})` });
    }
    for (const h of P.handoffs || [])
      if (addressedTo(S, P, h, me))
        items.push({ p: P.id, id: h.id, line: `ruler: ${P.id} ${h.id} 받은 일 ← ${who(h)}: ${h.note || '(메모 없음)'}` });
  }
  return deliverItems(store, evName, items);
}

function logError(store, e) {
  try { if (store) fs.appendFileSync(path.join(store.HOME, 'hook-errors.log'), new Date().toISOString() + ' ' + (e.stack || e) + '\n'); } catch {}
}

module.exports = { events, deliver, deliverItems, deliverClaude, logError };

if (require.main === module) {
  let store;
  try {
    const h = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (!process.env.CLAUDE_CODE_HOST_SESSION_ID && !process.env.CLAUDE_CODE_SESSION_ID && h.session_id) process.env.CLAUDE_CODE_SESSION_ID = h.session_id;
    store = require('../server/store');
    if (!store.muted()) { // 이 계정은 꺼 둠(config only/off)이면 아무것도 안 씀
      for (const e of events(h)) store.append(e);
      deliverClaude(store, h.hook_event_name);
    }
  } catch (e) { logError(store, e); }
  process.exit(0);
}
