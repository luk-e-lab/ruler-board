# Ruler 계약 v1.0 (lite)

함께 있는 파일: `event.schema.json`(로그 한 줄), `state.schema.json`(`GET /api/state`).

## 1. 원칙

- 원본은 **추가만 하는 이벤트 로그**. 상태는 언제나 로그를 처음부터 다시 읽어 리듀서로 계산한다. 상태 파일 없음.
- 쓰는 쪽(MCP 서버·훅)은 한 줄 append만 한다. 잠금 없음. 한 줄 4 KB 이하.
- 깨진 줄은 건너뛴다. 모르는 `k`·필드는 무시한다.
- 로컬 전용: HTTP는 `127.0.0.1`에만. 외부 전송 없음. Node 18+ 내장 모듈만.

## 2. 저장 위치

| 항목 | 값 |
|---|---|
| 기본 폴더 | Windows `%APPDATA%\ruler`, 그 밖 `$XDG_CONFIG_HOME/ruler` 또는 `~/.config/ruler` |
| 설정 | `<기본 폴더>/config.json`. `home`을 옮겼으면 `<home>/config.json`도 읽음(기본 폴더 쪽이 우선) |
| home | 환경 `RULER_HOME` > 설정 `home` > 기본 폴더 |
| 로그 조각 | `<home>/events/<pc>.jsonl` — **이 PC는 자기 조각에만 쓴다** |
| 옛 로그 | `<home>/events.jsonl` 있으면 읽기만 |
| 훅 오류 | `<home>/hook-errors.log` |

- `pc` = 환경 `RULER_PC` > 설정 `pc` > `os.hostname()`. 소문자, `[a-z0-9_-]` 밖은 `-`, 40자.
- 읽기: 모든 조각 + 옛 로그를 합쳐 `t` 순 **안정 정렬**(같은 시각은 옛 로그 → 조각 이름 순 → 파일 안 순서). 다른 프로세스가 쓰는 중인 마지막 줄(줄바꿈 전)은 읽지 않고 다음 읽기로 미룬다 — 건너뛰면 오래 사는 프로세스가 그 줄을 영영 잃는다.
- ETag = 파일마다 `size-mtime`을 이은 값.
- home을 동기화 폴더(OneDrive·Dropbox·Syncthing)에 두면 여러 PC가 서버 없이 같은 판을 본다. 파일마다 쓰는 PC가 하나라 충돌이 없다.

설정 예:

```json
{ "home": "D:/OneDrive/ruler", "pc": "desk", "port": 47810,
  "accounts": { "<계정 UUID 또는 짧은 id>": "개인" } }
```

### 2-1. 진행판 포트

- 선호 포트 = `RULER_PORT` → config `port` → 47810. 거기서부터 20개를 차례로 본다.
- 포트에 `GET /api/ping`을 보내 `{app:"ruler", home, pc}`가 오고 home·pc가 같으면 이미 맡은 세션이 있는 것 → 띄우지 않고 `RULER_RETRY_MS`(기본 15초)마다 다시 봐서 그 세션이 끝나면 이어받는다.
- 그 밖(다른 프로그램, 다른 home의 ruler)이 쥐고 있으면 다음 포트로. 20개가 다 막히면 OS가 주는 빈 포트.
- 실제로 뜬 포트는 `<home>/board-<pc>.json` `{port, pid}`(PC마다 따로). pid가 죽었으면 없는 것으로 본다. `ruler_status` 첫 줄이 이 주소.

### 2-2. 계정별 켜고 끄기

- 설정 `only: [...]`가 있으면 그 계정만 기록, 없으면 `off: [...]`의 계정은 기록 안 함. 항목은 별명·짧은 id·UUID.
- 꺼진 계정: 훅은 아무것도 쓰지 않고 끝남, 쓰기 도구는 `이 계정(<이름>)은 ruler 꺼짐 …`만 돌려줌, `ruler_status`는 읽기만 하고 그 줄을 붙임.
- 설정은 매번 다시 읽는다(재시작 없이 적용). `ruler_status` 첫 줄 = `진행판 <주소> · 지금 계정 <이름> (<id>)`.

## 3. 신원

| 필드 | 정하는 법 |
|---|---|
| `account` | `RULER_ACCOUNT`가 있으면 그 값(소문자, Codex 플러그인은 `codex`), 없으면 `CLAUDE_CODE_ACCOUNT_UUID`의 sha1 앞 8자리. 없으면 `local`. **어떤 계정도 쓰기를 막지 않는다** |
| 표시 이름 | 설정 `accounts`의 별명. 키: 짧은 id(8자리)·`local`·`codex`는 그대로, `id:<계정>`은 `RULER_ACCOUNT` 계정, 그 밖은 UUID(짧은 id로 바꿈). 값: 별명 하나 또는 `[표시 별명, 다른 이름…]`(다른 이름도 `to_account`·`account`·`only`/`off`에서 통함). 없으면 `계정 ab12`, `local`은 `기본`, `codex`는 `Codex` |
| `session` | `CLAUDE_CODE_HOST_SESSION_ID` > `RULER_SESSION`(Codex 훅이 채팅에 맞춰 줌) > `CLAUDE_CODE_SESSION_ID` > 훅은 입력의 `session_id` > `RULER_SESSION_AUTO=<접두어>`면 프로세스마다 `<접두어>-<8hex>`(Codex MCP) > 프로세스별 `proc-<pid>-…` |
| `pc` | 2번 |
| 프로젝트 | 도구 인자 `project` > 이 프로세스가 마지막에 쓴 것 > 이 세션이 로그에 마지막으로 쓴 것 > `CLAUDE_PROJECT_DIR`(없으면 cwd)의 폴더 이름 |

## 4. 이벤트

모든 줄: `k`, `t`(ISO), `account`, `session`, `pc`. 선택: `p`(프로젝트), `a`(에이전트 표시 이름).

| k | 누가 | 필드 | 효과 |
|---|---|---|---|
| `plan` | 도구 | `majors[]`, `note?` | 큰 눈금 제안 → 승인 `A#`(kind=plan). 승인 전엔 반영 안 됨 |
| `ask` | 도구 | `text`, `target?`, `to?`, `to_account?`, `to_session?` | 승인 요청 `A#`. target 눈금은 `approval`. `to`가 있으면 사용자 대신 그 에이전트에게 묻는 질문(8번) |
| `decide` | 도구·웹 | `id`, `ok`, `note?` | 승인·거절. plan 승인이면 큰 눈금 교체(같은 제목은 유지). 웹은 `a: "user(web)"` |
| `split` | 도구 | `major`, `add[]`, `drop[]` | 작은 눈금 추가/제외. 첫 쪼개기 뒤 추가분은 `grew` |
| `tick` | 도구 | `id`, `st`, `note?` | 상태 변경. 작은 눈금이 다 끝나면 큰 눈금 자동 완료 |
| `handoff` | 도구·훅 | `to`, `from?`, `note?`, `via`, `to_account?`, `to_session?` | 관계도 화살표. `via`: `ruler`/`message`/`session`/`agent`. `via: ruler`는 프로젝트에 `H#`로 남고 받는 세션에 전달(8번) |
| `bind` | 도구 | `major?`, `cwd?` | 선택. 세션 ↔ 이름·프로젝트·큰 눈금 |
| `hplan` | 훅 | `items[]` 또는 `advance`/`done[]`/`start`/`wrap` | 세션 작업 목록 → bind된 큰 눈금의 작은 눈금으로 동기화 |
| `hook` | 훅 | `ev`, `tool?`, `info?`, `cwd?`, `notable?` | 활동 표시. 피드에는 `notable`만 |
| `deliv` | 훅 | `p`, `id` | 전달했음(한 번만). `id`: `A#` 결정, `A#:to` 받은 질문, `H#` 받은 일 |

상태: `wait` `doing` `done` `blocked` `approval` (+ 작은 눈금 `dropped`).
id: 큰 눈금 `M1…`, 작은 눈금 `M1.1…` — 프로젝트 안 순번.
**요청 id는 순번이 아니다.** `plan`·`ask`·`handoff`는 쓸 때 요청 고유 키 `rid`(12자리 16진)를 받고, id는 그 키 **전체**다: 승인 `A-<rid 12자리>`, 넘긴 일 `H-<rid 12자리>`. 앞부분만 줄인 꼴(`A-3f9a1c…`)은 진행판 화면 표시용일 뿐 조회·결정에 쓰지 않는다(앞부분이 같은 요청이 나중에 합쳐질 수 있으므로). 그래서 동시에 쓰거나 다른 PC 로그가 더 이른 시각으로 늦게 합쳐져도 **id가 바뀌지 않는다.** 같은 `rid`가 두 번 들어오면(동기화 중복) 하나로 본다. 조회·결정·전달·중복 방지는 모두 이 id(= `rid`)로 한다. `rid`가 없는 옛 줄만 예전처럼 순번 `A1`·`H1`.
`decide`는 결정 고유 키 `did`를 받는다. 결정은 **요청별 잠금(`<home>/decide-lock/`) 안에서 확인 → 기록 → 확정**한다: 잠금 안에서 아직 결정 전인지 보고, 앞선 모든 줄보다 늦은 시각으로 기록하고, 자기 `did`가 효력인지 확인한다. 그래서 같은 PC의 여러 세션이 동시에 결정해도 성공 답은 하나뿐이고 그것이 실제 상태다. 잠금 파일을 만들 때 `EEXIST`뿐 아니라 Windows가 지우는 중인 파일에 내는 `EPERM`·`EACCES`·`EBUSY`도 "누가 쥐고 있음"으로 보고 다시 시도한다. 5초 안에 못 잡으면 도구는 `충돌(재시도 가능): …`, 웹은 `409 {error: "busy", retry: true}`. 웹의 `400`은 요청 본문이 JSON이 아닐 때뿐, 그 밖의 서버 오류는 `500`. 같은 요청에 결정이 여럿이면 로그에서 먼저인 것만 효력이고, 진 쪽은 "충돌"로 답한다. 이미 결정된 요청에 다시 결정하면 기록하지 않고 지금 상태를 돌려준다(도구: 오류 `충돌: A-… 이미 거절됨(시각, 누가)`, 웹: `409 {id, st, by, decidedAt}`).

## 5. 상태 (`GET /api/state`)

```
{ projects: { <id>: { id, majors[{id,title,st,minors[{id,title,st,agent,account,session}],total,done,grew}],
                      approvals[{id,kind,text,st,agent,account,session,to?,toAccount?,toSession?,by?,byAccount?,...}],
                      handoffs[{id,from,account,session,to,toAccount,toSession,note,t}], pending, cur, updated, proposed } },
  sessions: { <id>: { id, account, pc, agent?, project?, major?, cwd?, plan? } },
  agents:   { <name>: { name, account, pc, seen, tool, project, sessions[] } },
  accounts: { <id>: { id, name, seen } },
  pcs: [ "<pc>", … ],
  edges: [ { from, to, note, t, via, account } ],
  feed: [ 최근 200개, 각 항목에 who, notes[] ],
  last }
```

- `notes[].kind`(`major_done`/`blocked`/`approval`)만 알림 근거.
- 필드를 더하는 것은 자유, 지우거나 뜻을 바꾸는 것은 계약 변경.
- `POST /api/decide` `{project, id, ok, note}` — 헤더 `X-Ruler: 1` 필수(CSRF 막기).

## 6. MCP 도구 (서버 이름 `ruler`, stdio)

| 도구 | 필수 | 선택 | 답 |
|---|---|---|---|
| `ruler_plan` | `majors[]` | `project`, `agent`, `note` | `A# 승인대기 (<프로젝트>)` |
| `ruler_split` | `major` | `add[]`, `drop[]` | `M1: M1.1,M1.2…` |
| `ruler_tick` | `id`, `st` | `note` | `ok M1 2/3 doing` — 작은 눈금 `doing`이면 `여기서 일하는 다른 세션: …`(같은 프로젝트, 다른 세션·계정) |
| `ruler_ask` | `text` | `target`, `to`, `to_account`, `to_session` | `A# 승인대기 (…)` (+ `→ <계정> <세션>` 또는 전달 안 되는 사유) |
| `ruler_decide` | `id`, `ok` | `note` | `ok A# 승인|거절 — <요청 앞부분>`(무엇을 결정했는지 확인) — 사용자 요청은 사용자가 채팅에서 답했을 때만, 나에게 온 질문은 내가 답할 때 |
| `ruler_handoff` | `to` | `note`, `to_account`, `to_session` | `ok H# (…)` (+ `→ <계정> <세션>` 또는 사유) |
| `ruler_bind` | — | `project`, `agent`, `major` | `ok <프로젝트> …` — 선택 |
| `ruler_status` | — | `project`, `all`, `account`(id 또는 별명), `id`(A# 또는 H#), `inbox` | 요약 텍스트. `id`면 그 승인·넘긴 일 하나, `inbox`면 이 세션 앞으로 온 일·질문(8번 주소 규칙) |

`project`·`agent`는 한 번 주면 그 프로세스가 기억한다.

## 7. 훅

- 플러그인 `hooks/hooks.json`: `SessionStart`, `UserPromptSubmit`, `PostToolUse`(`*`), `Stop`, `SubagentStop` → `node hooks/hook.js`.
- 훅은 자기 PC 조각에 append만 하고 항상 exit 0. stdout은 비운다.
- 예외(전달): 받는 세션의 다음 `PostToolUse`/`UserPromptSubmit`에서 `hookSpecificOutput.additionalContext`로 한 줄씩 한 번만 넣는다. 8번.
  순서: 항목별 잠금(`<home>/deliv-lock/`) → 출력 → `deliv` → 잠금 해제. 출력이 실패하면 `deliv`가 없어 다음 훅이 다시 보낸다.
- `mcp__…ruler…__ruler_*` 도구 호출은 서버가 이미 기록하므로 훅은 쓰지 않는다.

## 8. 전달 (같은 PC의 다른 계정 사이 포함)

메시지 도구가 계정을 넘지 못하므로 로그가 우편함 역할을 한다. 받는 쪽 = **프로젝트 + 계정 + 세션.**

1. 결정 → 요청한 세션: 웹의 사용자 결정, 또는 `to`로 물은 질문에 받는 쪽이 `ruler_decide`한 답. `ruler: <p> A# 승인됨|거절됨 [(<계정> <답한 이름>)] — 메모`. 받는 조건: **같은 계정 + 같은 세션 id + 그 세션이 지금 그 프로젝트**(bind한 프로젝트 또는 마지막으로 기록한 프로젝트). 서버가 세션 id를 못 받은 요청(`proc-…`)은 자동 전달하지 않는다 → `ruler_status({project, id})`.
2. 받은 질문: `ruler: <p> A# 질문 ← <계정> <이름>: <내용> — 답: ruler_decide(...)` (`deliv` `A#:to`).
3. 받은 일: `ruler: <p> H# 받은 일 ← <계정> <이름>: <메모>` (`deliv` `H#`).
4. 주소 풀기(보내는 도구): `to`가 세션 id이거나 `to_session`이면 그 세션. 이름이면 그 프로젝트에서 그 이름인 세션(`to_account`를 주면 그 계정 안에서) — 하나면 `to_session`·`to_account`를 채운다. 둘 이상이면 **받는 쪽을 정하지 않는다(계정도 안 적음) → 아무도 받지 않음**, 답에 "전달 보류"와 후보 세션 id(계정). `to_session`으로 다시 보내야 전달. 아직 없으면 `to_account`를 줄 때만 남겨 두되, 그 이름이 다른 계정에만 있으면 보류. 남겨 둔 것은 그 이름(또는 `to`가 계정이면 그 계정)의 세션이 그 프로젝트 **전체에서 하나**이고 그게 받는 계정일 때만 받는다. `to_account`도 없으면 화살표만.
5. 받는 세션의 프로젝트 = `ruler_bind`의 `project`(없으면 그 세션 작업 폴더 이름, 3번), 또는 그 세션이 마지막으로 기록한 프로젝트. **웹 결정(`a: user(web)`)은 진행판을 쥔 세션의 기록으로 치지 않는다.** 보낸 세션 자신, 다른 프로젝트, 다른 계정은 받지 않는다.
6. Codex(`plugins/ruler/`, 계정 `codex`): 참여한 채팅(`ruler_bind` 결과로 채팅 ↔ 세션 키를 이음)만 기록. **하위 에이전트(`agent_id`)의 bind는 참여로 치지 않는다.** 질문 본문 저장 안 함. 자동 알림은 기본 꺼짐(`RULER_CODEX_NOTIFY=1` 또는 `<home>/codex-notify.on`), 켜면 1번 결정만 `ruler: <p> A# 승인됨|거절됨`(메모 없음), 그리고 그 MCP 키에 **지금까지 이어진 채팅이 하나뿐**일 때만(한 번이라도 나눠 쓴 키는 영구히 조회로). 받은 일·질문은 Codex 훅이 출력하지 않는다(조회로). 실행 경로는 `node plugins/ruler/set-paths.js`가 버전·해시별 고정 복사본(`<기본 폴더>/codex-runtime/<버전>-<해시>/`, `runtime.json`에 파일별 sha256)으로 맞춘다. `--live`는 작업 폴더(개발용).
Codex 채팅 연결은 `<home>/codex-links.jsonl`에 한 줄씩 덧붙인다(동시에 이어도 서로 덮지 않음, 1.2.1의 `codex-chats.json`은 읽기만).
7. 시험: `test/cross.js`, `test/codex.js`, `test/defects.js`(재검증 실패 사례), `test/ids.js`(동시 요청 반복·지연 동기화·결정 충돌·세션 5개 동시 결정 반복·rid 앞자리 충돌·웹+MCP 동시 결정 반복·반쯤 쓰인 줄) (`npm test`).
