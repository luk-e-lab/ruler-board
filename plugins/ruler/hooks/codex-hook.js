#!/usr/bin/env node
// Codex 훅 어댑터(ruler-board lite). 채팅은 훅 stdin의 session_id로 구분한다(고정 키 없음).
//
// 참여: 이 채팅에서 ruler_bind를 부르면, 그 도구 호출 뒤 PostToolUse 훅이 결과("ok <프로젝트> … (Codex·codex-xxxxxxxx)")를 읽어
//       채팅 ID ↔ MCP 세션 키를 <RULER_HOME>/codex-links.jsonl에 한 줄 덧붙인다(동시에 여러 채팅이 이어도 서로 덮지 않음). 이것이 유일한 참여 경로다.
// 미참여 채팅: 보드에 아무것도 쓰지 않고, 로그도 읽지 않고, 알림도 가져가지 않고 바로 끝난다.
// 참여 채팅: 활동만 기록하고 질문 본문은 남기지 않는다(켜기: RULER_CODEX_PROMPT=1 또는 <RULER_HOME>/codex-prompt.on).
// 자동 승인 알림: 기본 꺼짐. MCP가 채팅별로 따로 뜨는지 실제 앱에서 확인한 뒤 켠다
//       (RULER_CODEX_NOTIFY=1 또는 <RULER_HOME>/codex-notify.on). 꺼져 있으면 ruler_status({project, id})로 조회.
// 알림 조건: 프로젝트(바인딩한 것) + 계정 codex + 요청 세션(이 채팅의 MCP 키)이 모두 맞고,
//       그 MCP 키에 지금까지 이어진 채팅이 이 채팅 하나뿐이며(한 번이라도 나눠 쓴 키는 영구히 자동 알림 없음),
//       하위 에이전트(agent_id가 있는 입력)가 아닐 때만. 내용은 프로젝트·요청 ID·상태뿐.
// 하위 에이전트의 ruler_bind는 부모 채팅을 참여시키지 않는다(무시).
'use strict';
const fs = require('fs');
const path = require('path');

process.env.RULER_ACCOUNT = 'codex';
delete process.env.CLAUDE_CODE_HOST_SESSION_ID;   // Claude 쪽 값이 섞여 들어오지 않게
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.RULER_SESSION;                 // 세션 키는 아래에서 참여 정보로만 정한다
delete process.env.RULER_SESSION_AUTO;

const store = require('../../../server/store');
const OLD = path.join(store.HOME, 'codex-chats.json');    // 1.2.1까지의 모양(읽기만)
const LINKS = path.join(store.HOME, 'codex-links.jsonl');  // 한 줄 = { chat, session, p, t } — 덧붙이기만
const on = (env, file) => process.env[env] === '1' || fs.existsSync(path.join(store.HOME, file));

// 결과: { chats: { <채팅>: { session, p, t } }(마지막 연결), keys: { <MCP 키>: [그 키에 이어졌던 채팅들] } }
function readChats() {
  const d = { chats: {}, keys: {} };
  const add = (chat, v) => {
    if (!chat || !v || !v.session) return;
    d.chats[chat] = { session: v.session, p: v.p || null, t: v.t || null };
    const k = (d.keys[v.session] = d.keys[v.session] || []);
    if (!k.includes(chat)) k.push(chat);
  };
  try {
    const o = JSON.parse(fs.readFileSync(OLD, 'utf8')) || {};
    for (const [c, v] of Object.entries(o.chats || o)) add(c, v);
    for (const [k, cs] of Object.entries(o.keys || {})) for (const c of cs) { const a = (d.keys[k] = d.keys[k] || []); if (!a.includes(c)) a.push(c); }
  } catch {}
  let text = ''; try { text = fs.readFileSync(LINKS, 'utf8'); } catch {}
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const e = JSON.parse(line); add(e.chat, e); } catch {} }
  return d;
}
function addLink(chat, session, p) {
  fs.mkdirSync(store.HOME, { recursive: true });
  fs.appendFileSync(LINKS, JSON.stringify({ chat, session, p, t: new Date().toISOString() }) + '\n');
}

// ruler_bind 결과에서 프로젝트와 MCP 세션 키를 꺼낸다. 형식: ok <프로젝트> [큰 눈금] (<계정 이름>·codex-xxxxxxxx)
function bindResult(h) {
  if (h.hook_event_name !== 'PostToolUse' || !/^mcp__.*ruler.*__ruler_bind$/.test(h.tool_name || '')) return null;
  const r = h.tool_response;
  const text = typeof r === 'string' ? r : JSON.stringify(r || '');
  // 답: "ok <프로젝트>[ <큰 눈금>] (<계정 이름>·codex-xxxxxxxx)". 프로젝트에 공백이 있어도 되게 끝에서부터 자른다
  const m = /ok (.+) \([^()]*·(codex-[0-9a-f]{8})\)/.exec(text.replace(/\\n/g, '\n'));
  if (!m) return null;
  const inp = h.tool_input || {};
  let p = typeof inp.project === 'string' && inp.project ? inp.project : m[1];
  if (!inp.project && typeof inp.major === 'string' && inp.major && p.endsWith(' ' + inp.major)) p = p.slice(0, -(inp.major.length + 1));
  return { session: m[2], p };
}

function main() {
  let h; try { h = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const chat = typeof h.session_id === 'string' && h.session_id ? h.session_id : null;
  if (!chat) return;   // 채팅을 식별할 수 없으면 저장도 전달도 하지 않는다
  if (store.muted()) return;   // config only/off로 codex를 꺼 두었으면 아무것도 안 함

  const joined = h.agent_id ? null : bindResult(h);   // 하위 에이전트의 bind는 부모 채팅을 참여시키지 않음
  if (joined) addLink(chat, joined.session, joined.p);
  const data = readChats();
  const link = data.chats[chat];
  if (!link || !link.session) return;   // 미참여: 여기서 끝(로그를 읽지도 쓰지도 않음)

  process.env.RULER_SESSION = link.session;
  const hook = require('../../../hooks/hook.js');
  const prompt = on('RULER_CODEX_PROMPT', 'codex-prompt.on');
  for (const e of hook.events(h, { prompt })) store.append(e);

  if (!on('RULER_CODEX_NOTIFY', 'codex-notify.on')) return;
  if (h.agent_id) return;                                                     // 하위 에이전트는 부모 session_id를 같이 쓴다 → 소비하지 않음
  if (!link.p) return;                                                        // 프로젝트 없이 참여했으면 자동 알림 없음(조회로)
  // 이 키에 한 번이라도 다른 채팅이 이어졌으면(지금은 떠났어도) 누가 요청했는지 모름 → 자동 알림 없음(조회로)
  if ((data.keys[link.session] || []).length !== 1) return;
  hook.deliver(store, h.hook_event_name,
    (P, a) => P.id === link.p && a.account === 'codex' && a.session === link.session,
    (P, a) => `ruler: ${P.id} ${a.id} ${a.st === 'ok' ? '승인됨' : '거절됨'}`);
}

try { main(); } catch (e) {
  try { fs.appendFileSync(path.join(store.HOME, 'hook-errors.log'), new Date().toISOString() + ' codex ' + (e.stack || e) + '\n'); } catch {}
}
process.exit(0);
