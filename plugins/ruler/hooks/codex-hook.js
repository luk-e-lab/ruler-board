#!/usr/bin/env node
// Codex 훅 어댑터(ruler-board lite). 채팅은 훅 stdin의 session_id로 구분한다(고정 키 없음).
//
// 참여: 이 채팅에서 ruler_bind를 부르면, 그 도구 호출 뒤 PostToolUse 훅이 결과("ok <프로젝트> … (Codex·codex-xxxxxxxx)")를 읽어
//       채팅 ID ↔ MCP 세션 키를 <RULER_HOME>/codex-chats.json에 잇는다. 이것이 유일한 참여 경로다.
// 미참여 채팅: 보드에 아무것도 쓰지 않고, 로그도 읽지 않고, 알림도 가져가지 않고 바로 끝난다.
// 참여 채팅: 활동만 기록하고 질문 본문은 남기지 않는다(켜기: RULER_CODEX_PROMPT=1 또는 <RULER_HOME>/codex-prompt.on).
// 자동 승인 알림: 기본 꺼짐. MCP가 채팅별로 따로 뜨는지 실제 앱에서 확인한 뒤 켠다
//       (RULER_CODEX_NOTIFY=1 또는 <RULER_HOME>/codex-notify.on). 꺼져 있으면 ruler_status({project, id})로 조회.
// 알림 조건: 프로젝트(바인딩한 것) + 계정 codex + 요청 세션(이 채팅의 MCP 키)이 모두 맞고,
//       그 MCP 키를 쓰는 채팅이 하나뿐이며, 하위 에이전트(agent_id가 있는 입력)가 아닐 때만. 내용은 프로젝트·요청 ID·상태뿐.
'use strict';
const fs = require('fs');
const path = require('path');

process.env.RULER_ACCOUNT = 'codex';
delete process.env.CLAUDE_CODE_HOST_SESSION_ID;   // Claude 쪽 값이 섞여 들어오지 않게
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.RULER_SESSION;                 // 세션 키는 아래에서 참여 정보로만 정한다
delete process.env.RULER_SESSION_AUTO;

const store = require('../../../server/store');
const CHATS = path.join(store.HOME, 'codex-chats.json');
const on = (env, file) => process.env[env] === '1' || fs.existsSync(path.join(store.HOME, file));

function readChats() { try { return JSON.parse(fs.readFileSync(CHATS, 'utf8')) || {}; } catch { return {}; } }
function writeChats(m) {
  fs.mkdirSync(store.HOME, { recursive: true });
  const tmp = CHATS + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 1));
  fs.renameSync(tmp, CHATS);
}

// ruler_bind 결과에서 프로젝트와 MCP 세션 키를 꺼낸다. 형식: ok <프로젝트> [큰 눈금] (<계정 이름>·codex-xxxxxxxx)
function bindResult(h) {
  if (h.hook_event_name !== 'PostToolUse' || !/^mcp__.*ruler.*__ruler_bind$/.test(h.tool_name || '')) return null;
  const r = h.tool_response;
  const text = typeof r === 'string' ? r : JSON.stringify(r || '');
  const m = /ok (\S+)[^"\n]*·(codex-[0-9a-f]{8})\)/.exec(text);
  if (!m) return null;
  return { session: m[2], p: m[1] };
}

function main() {
  let h; try { h = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const chat = typeof h.session_id === 'string' && h.session_id ? h.session_id : null;
  if (!chat) return;   // 채팅을 식별할 수 없으면 저장도 전달도 하지 않는다
  if (store.muted()) return;   // config only/off로 codex를 꺼 두었으면 아무것도 안 함

  const joined = bindResult(h);
  let chats = readChats();
  if (joined) {
    chats[chat] = { session: joined.session, p: joined.p, t: new Date().toISOString() };
    writeChats(chats);
  }
  const link = chats[chat];
  if (!link || !link.session) return;   // 미참여: 여기서 끝(로그를 읽지도 쓰지도 않음)

  process.env.RULER_SESSION = link.session;
  const hook = require('../../../hooks/hook.js');
  const prompt = on('RULER_CODEX_PROMPT', 'codex-prompt.on');
  for (const e of hook.events(h, { prompt })) store.append(e);

  if (!on('RULER_CODEX_NOTIFY', 'codex-notify.on')) return;
  if (h.agent_id) return;                                                     // 하위 에이전트는 부모 session_id를 같이 쓴다 → 소비하지 않음
  if (!link.p) return;                                                        // 프로젝트 없이 참여했으면 자동 알림 없음(조회로)
  if (Object.values(chats).filter((c) => c && c.session === link.session).length !== 1) return; // MCP를 여러 채팅이 나눠 쓰면 누가 요청했는지 모름
  hook.deliver(store, h.hook_event_name,
    (P, a) => P.id === link.p && a.account === 'codex' && a.session === link.session,
    (P, a) => `ruler: ${P.id} ${a.id} ${a.st === 'ok' ? '승인됨' : '거절됨'}`);
}

try { main(); } catch (e) {
  try { fs.appendFileSync(path.join(store.HOME, 'hook-errors.log'), new Date().toISOString() + ' codex ' + (e.stack || e) + '\n'); } catch {}
}
process.exit(0);
