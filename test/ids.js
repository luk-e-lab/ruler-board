// 요청 id 안정성 시험(1.2.2 재검증 요구 4):
//  ① 동시 요청 반복 — 독립 MCP 5개가 승인 요청·계획·넘긴 일을 동시에 여러 번: 답의 id가 늘 자기 요청이고, 그 id로 한 결정이 그 요청에만
//  ② 지연 동기화 — 다른 PC 로그가 더 이른 시각으로 늦게 합쳐져도 기존 id가 그대로, 같은 결정이 두 번 가거나 새 결정이 빠지지 않음
//  ③ 이미 결정된 요청 — 도구는 충돌 오류와 지금 상태, 웹은 409. 상태는 바뀌지 않음
//  ④ 세션 5개가 같은 요청에 동시에 결정(승인·거절 섞어) 반복 — 성공 답은 늘 하나, 최종 상태 = 그 성공 답
//  ⑤ rid 앞 6자리가 같은 두 요청(하나는 다른 PC에서 더 이른 시각으로 늦게) — id가 섞이지 않고 결정·전달이 제 요청에
//  ⑦ 다른 프로세스들이 긴 줄을 계속 쓰는 동안 오래 사는 읽는 쪽(진행판·MCP처럼)이 읽어도, 반쯤 쓰인 줄을 잃거나 잘못 세지 않음
//  ⑥ 웹(진행판 프로세스)과 MCP 세션들이 같은 요청에 동시에 결정 반복(기본 60, RULER_IDS_WEB_ROUNDS=400) — 응답은 성공 하나 + 나머지 전부 충돌(웹 409, 도구 "충돌:")
// 임시 기본 폴더·RULER_HOME만 쓴다(진행판 HTTP는 이 프로세스 안에서 handler만 부른다).
'use strict';
const { spawn, spawnSync } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path'), assert = require('assert');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const home = tmp('ruler-ids-'), cfg = tmp('ruler-ids-cfg-');
const base = { ...process.env, APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'one', RULER_NO_HTTP: '1' };
for (const k of ['RULER_ACCOUNT', 'RULER_SESSION', 'RULER_SESSION_AUTO', 'RULER_AGENT', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_SESSION_ID', 'RULER_HOOK_FAIL_OUTPUT']) delete base[k];
Object.assign(process.env, { APPDATA: cfg, XDG_CONFIG_HOME: cfg, RULER_HOME: home, RULER_PC: 'one', CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: 'local_webhold' });
const ROUNDS = Number(process.env.RULER_IDS_ROUNDS || 16);
const DECIDE_ROUNDS = Number(process.env.RULER_IDS_DECIDE_ROUNDS || 40);
const WEB_ROUNDS = Number(process.env.RULER_IDS_WEB_ROUNDS || 60);
const idOf = (s) => (/\b([AH]-[0-9a-f]{6,12})\b/.exec(s) || [])[1];

const procs = [];
function mcp(env) {
  const cp = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  procs.push(cp);
  let buf = '', id = 0; const wait = {};
  cp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); wait[m.id](m); } });
  return (name, args) => new Promise((r) => { wait[++id] = (m) => r({ text: m.result.content[0].text, err: !!m.result.isError }); cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
}
const ok = async (p) => { const r = await p; assert.ok(!r.err, r.text); return r.text; };
const claude = (host, pc) => ({ CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a', CLAUDE_CODE_HOST_SESSION_ID: host, ...(pc ? { RULER_PC: pc } : {}) });
function hook(host, pc) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'hook.js')], { env: { ...base, ...claude(host, pc) }, input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }), encoding: 'utf8' });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
// 진행판 POST /api/decide를 이 프로세스에서 handler로 직접
const http = require(path.join(ROOT, 'server', 'http.js'));
const store = require(path.join(ROOT, 'server', 'store.js'));
function webDecide(body) {
  return new Promise((resolve) => {
    const { PassThrough } = require('stream');
    const req = new PassThrough(); Object.assign(req, { url: '/api/decide', method: 'POST', headers: { 'x-ruler': '1' } });
    const res = { code: 0, body: '', writeHead(c) { this.code = c; }, end(b) { this.body = String(b || ''); resolve({ code: this.code, json: this.body ? JSON.parse(this.body) : null }); }, setHeader() {} };
    http.handler(req, res);
    req.end(JSON.stringify(body));
  });
}

(async () => {
  // ---- ① 동시 요청 반복 ----
  const N = 5;
  const calls = Array.from({ length: N }, (_, i) => mcp(claude('local_w' + i)));
  for (let i = 0; i < N; i++) await ok(calls[i]('ruler_bind', { project: 'stress', agent: 'w' + i }));
  const mine = [];   // { who, kind, id, text }
  for (let round = 0; round < ROUNDS; round++) {
    const outs = await Promise.all(calls.flatMap((c, i) => [
      ok(c('ruler_ask', { project: 'stress', text: `ask ${round}-${i}` })).then((t) => ({ who: i, kind: 'ask', id: idOf(t), text: `ask ${round}-${i}` })),
      ok(c('ruler_plan', { project: 'stress', majors: [`m ${round}-${i}`], note: `plan ${round}-${i}` })).then((t) => ({ who: i, kind: 'plan', id: idOf(t), text: `plan ${round}-${i}` })),
      ok(c('ruler_handoff', { project: 'stress', to: 'w' + ((i + 1) % N), note: `ho ${round}-${i}` })).then((t) => ({ who: i, kind: 'handoff', id: idOf(t), text: `ho ${round}-${i}` })),
    ]));
    mine.push(...outs);
  }
  const S1 = store.state().projects.stress;
  const ids = mine.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, '같은 id를 받은 요청이 있음');
  for (const m of mine) {
    const x = m.kind === 'handoff' ? S1.handoffs.find((h) => h.id === m.id) : S1.approvals.find((a) => a.id === m.id);
    assert.ok(x, '답의 id가 없음 ' + m.id);
    assert.equal(m.kind === 'handoff' ? x.note : x.text, m.text, `답의 id ${m.id}가 남의 요청을 가리킴`);
    assert.equal(x.session, 'local_w' + m.who);
  }
  // 각 요청을 다른 세션이 그 id로 결정(동시에) → 정확히 그 요청만, 받은 결정이 그대로
  const reqs = mine.filter((m) => m.kind !== 'handoff');
  const want = {};
  await Promise.all(reqs.map((m, j) => { const yes = j % 3 !== 0; want[m.id] = yes ? 'ok' : 'no'; return ok(calls[(m.who + 2) % N]('ruler_decide', { project: 'stress', id: m.id, ok: yes, note: 'n-' + m.id })); }));
  const S2 = store.state().projects.stress;
  for (const m of reqs) {
    const a = S2.approvals.find((x) => x.id === m.id);
    assert.equal(a.st, want[m.id], `${m.id} 결정이 다름`);
    assert.equal(a.note, 'n-' + m.id, `${m.id}에 남의 결정 메모가 붙음`);
    assert.equal(a.text, m.text);
  }
  console.log(`ids ① 동시 요청 ok — ${mine.length}건(승인 ${ROUNDS * N}·계획 ${ROUNDS * N}·넘긴 일 ${ROUNDS * N}), 결정 ${reqs.length}건`);

  // ---- ② 지연 동기화: 다른 PC(two) 로그가 더 이른 시각으로 늦게 합쳐짐 ----
  {
    const me = mcp(claude('local_sync'));
    await ok(me('ruler_bind', { project: 'sync', agent: 's' }));
    const mineId = idOf(await ok(me('ruler_ask', { project: 'sync', text: '이 PC 요청' })));
    const r = await webDecide({ project: 'sync', id: mineId, ok: true });
    assert.equal(r.code, 200);
    assert.match(hook('local_sync'), new RegExp(`ruler: sync ${mineId} 승인됨`));
    // 다른 PC 조각: 이 PC 요청보다 이른 시각의 bind·요청, 그 뒤 거절(모두 늦게 도착)
    const early = new Date(Date.now() - 3600e3).toISOString(), later = new Date(Date.now() - 1800e3).toISOString();
    const two = path.join(home, 'events', 'two.jsonl');
    const ev = (o) => JSON.stringify({ account: store.shortId('uuid-a'), session: 'local_pc2', pc: 'two', ...o }) + '\n';
    fs.writeFileSync(two, ev({ k: 'bind', p: 'sync', a: 'p2', t: early }) + ev({ k: 'ask', p: 'sync', text: '다른 PC 요청', rid: 'beefbeef0001', t: early }) + ev({ k: 'decide', p: 'sync', id: 'A-beefbeef0001', rid: 'beefbeef0001', ok: false, note: '거절', a: 'user(web)', did: 'd00000000001', t: later }));
    const S = store.state().projects.sync;
    assert.ok(S.approvals.find((a) => a.id === mineId && a.text === '이 PC 요청' && a.st === 'ok'), '늦은 동기화 뒤 기존 id가 바뀜');
    assert.ok(S.approvals.find((a) => a.id === 'A-beefbeef0001' && a.st === 'no'));
    assert.equal(hook('local_sync'), '', '같은 결정이 다시 전달됨');
    assert.match(hook('local_pc2', 'two'), /ruler: sync A-beefbeef0001 거절됨 — 거절/, '늦게 합쳐진 요청의 거절이 빠짐');
    assert.equal(hook('local_pc2', 'two'), '');
  }
  console.log('ids ② 지연 동기화 ok');

  // ---- ③ 이미 결정된 요청 ----
  {
    const c = mcp(claude('local_conf'));
    const q = idOf(await ok(c('ruler_ask', { project: 'conf', text: '한 번만' })));
    assert.equal((await webDecide({ project: 'conf', id: q, ok: false })).code, 200);
    const again = await c('ruler_decide', { project: 'conf', id: q, ok: true });
    assert.ok(again.err && /충돌: .*이미 거절됨/.test(again.text), again.text);
    const w = await webDecide({ project: 'conf', id: q, ok: true });
    assert.equal(w.code, 409); assert.equal(w.json.st, 'no');
    assert.equal(store.state().projects.conf.approvals.find((a) => a.id === q).st, 'no', '상태가 바뀜');
    // 결정이 동시에 둘: 하나만 ok, 다른 하나는 충돌(어느 쪽이든)
    const q2 = idOf(await ok(c('ruler_ask', { project: 'conf', text: '동시 결정' })));
    const d = mcp(claude('local_conf2'));
    const [x, y] = await Promise.all([c('ruler_decide', { project: 'conf', id: q2, ok: true }), d('ruler_decide', { project: 'conf', id: q2, ok: false })]);
    assert.equal([x, y].filter((r) => !r.err).length, 1, '동시 결정이 둘 다 성공으로 답함: ' + x.text + ' / ' + y.text);
    const final = store.state().projects.conf.approvals.find((a) => a.id === q2).st;
    const winner = !x.err ? 'ok' : 'no';
    assert.equal(final, winner, '성공이라고 답한 결정과 실제 상태가 다름');
    assert.equal((await c('ruler_decide', { project: 'conf', id: 'A-zzzzzzzzzzzz', ok: true })).err, true);
  }
  console.log('ids ③ 충돌 ok');

  // ---- ④ 세션 5개 동시 결정 반복 ----
  {
    const ds = Array.from({ length: 5 }, (_, i) => mcp(claude('local_d' + i)));
    const asker = mcp(claude('local_dask'));
    let multi = 0;
    for (let round = 0; round < DECIDE_ROUNDS; round++) {
      const q = idOf(await ok(asker('ruler_ask', { project: 'race', text: 'race ' + round })));
      const res = await Promise.all(ds.map((d, i) => d('ruler_decide', { project: 'race', id: q, ok: (i + round) % 2 === 0, note: 'by ' + i })));
      const wins = res.map((r, i) => ({ r, i })).filter((x) => !x.r.err);
      if (wins.length !== 1) multi++;
      assert.equal(wins.length, 1, `round ${round}: 성공 답이 ${wins.length}개 — ` + res.map((r) => r.text).join(' / '));
      const a = store.state().projects.race.approvals.find((x) => x.id === q);
      const w = wins[0].i;
      assert.equal(a.st, (w + round) % 2 === 0 ? 'ok' : 'no', `round ${round}: 성공이라 답한 결정과 실제 상태가 다름`);
      assert.equal(a.note, 'by ' + w);
      for (const x of res.filter((r) => r.err)) assert.match(x.text, /^충돌: /);
    }
    assert.equal(multi, 0);
  }
  console.log(`ids ④ 5세션 동시 결정 ok — ${DECIDE_ROUNDS}회`);

  // ---- ⑤ rid 앞 6자리가 같은 두 요청 ----
  {
    const me = mcp(claude('local_pre'));
    await ok(me('ruler_bind', { project: 'pre', agent: 'pre' }));
    // 이 PC 요청: rid를 직접 정해 기록(앞 6자리 c0ffee)
    const mineRid = 'c0ffee000001';
    const ap = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'server', 'store.js'))}).append(${JSON.stringify({ k: 'ask', p: 'pre', text: '이 PC 요청', rid: mineRid })})`], { env: { ...base, ...claude('local_pre') } });
    assert.equal(ap.status, 0, ap.stderr);
    const mineId = 'A-' + mineRid;
    assert.equal((await webDecide({ project: 'pre', id: mineId, ok: true })).code, 200);
    assert.match(hook('local_pre'), new RegExp(`ruler: pre ${mineId} 승인됨`));
    // 다른 PC: 앞 6자리가 같은 rid, 더 이른 시각, 그 뒤 거절 — 늦게 도착
    const early = new Date(Date.now() - 7200e3).toISOString(), later = new Date(Date.now() - 7000e3).toISOString();
    const ev = (o) => JSON.stringify({ account: store.shortId('uuid-a'), session: 'local_pre2', pc: 'three', ...o }) + '\n';
    fs.writeFileSync(path.join(home, 'events', 'three.jsonl'), ev({ k: 'bind', p: 'pre', a: 'p3', t: early }) + ev({ k: 'ask', p: 'pre', text: '다른 PC 요청', rid: 'c0ffee999999', t: early })
      + ev({ k: 'decide', p: 'pre', id: 'A-c0ffee999999', rid: 'c0ffee999999', ok: false, note: '거절', a: 'user(web)', did: 'd00000000002', t: later }));
    const S = store.state().projects.pre;
    const a1 = S.approvals.find((a) => a.id === mineId), a2 = S.approvals.find((a) => a.id === 'A-c0ffee999999');
    assert.ok(a1 && a1.text === '이 PC 요청' && a1.st === 'ok', '앞자리가 같은 요청이 합쳐진 뒤 기존 id가 다른 요청을 가리킴');
    assert.ok(a2 && a2.text === '다른 PC 요청' && a2.st === 'no');
    assert.equal(hook('local_pre'), '', '기존 승인이 다시 전달됨');
    assert.match(hook('local_pre2', 'three'), /ruler: pre A-c0ffee999999 거절됨 — 거절/, '새 거절이 빠짐');
    // 앞부분만으로는 결정하지 않음
    const amb = await me('ruler_decide', { project: 'pre', id: 'A-c0ffee', ok: true });
    assert.ok(amb.err && /그런 요청 없음/.test(amb.text), amb.text);
  }
  console.log('ids ⑤ 앞자리 충돌 ok');

  // ---- ⑥ 웹 + MCP 동시 결정 반복 — 웹은 진짜 진행판 프로세스(node server/http.js)에 HTTP로 ----
  {
    const web = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js')], { env: { ...base, ...claude('local_webproc'), RULER_PORT: String(46000 + (process.pid % 1500)) }, stdio: ['ignore', 'ignore', 'pipe'] });
    procs.push(web);
    let port = null;
    for (let i = 0; i < 100 && !port; i++) { await new Promise((r) => setTimeout(r, 50)); try { port = JSON.parse(fs.readFileSync(path.join(home, 'board-one.json'), 'utf8')).port; } catch {} }
    assert.ok(port, '진행판 프로세스가 안 뜸');
    const nodeHttp = require('http');
    const post = (body) => new Promise((resolve) => {
      const s = JSON.stringify(body);
      const rq = nodeHttp.request({ host: '127.0.0.1', port, path: '/api/decide', method: 'POST', headers: { 'X-Ruler': '1', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } }, (res) => {
        let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} resolve({ code: res.statusCode, json: j }); });
      });
      rq.on('error', (e) => resolve({ code: 0, json: { error: e.message } }));
      rq.end(s);
    });
    const ms = Array.from({ length: 4 }, (_, i) => mcp(claude('local_wm' + i)));
    const asker = mcp(claude('local_wmask'));
    const bad = [];
    for (let round = 0; round < WEB_ROUNDS; round++) {
      const q = idOf(await ok(asker('ruler_ask', { project: 'webrace', text: 'w ' + round })));
      const webs = [0, 1].map((k) => post({ project: 'webrace', id: q, ok: (round + k) % 2 === 0, note: 'web' + k }));
      const tools = ms.map((m, i) => m('ruler_decide', { project: 'webrace', id: q, ok: (round + i) % 2 === 1, note: 'mcp' + i }));
      const [w, mm] = await Promise.all([Promise.all(webs), Promise.all(tools)]);
      const kinds = [...w.map((r) => (r.code === 200 ? 'ok' : r.code === 409 ? 'conflict' : 'other:' + r.code + ' ' + JSON.stringify(r.json))),
        ...mm.map((r) => (!r.err ? 'ok' : /^충돌: /.test(r.text) ? 'conflict' : 'other: ' + r.text))];
      const okN = kinds.filter((k) => k === 'ok').length;
      const other = kinds.filter((k) => k.startsWith('other'));
      if (okN !== 1 || other.length) bad.push(`round ${round}: ok ${okN}, ${other.join(' | ')}`);
      const a = store.state().projects.webrace.approvals.find((x) => x.id === q);
      const wi = w.findIndex((r) => r.code === 200), mi = mm.findIndex((r) => !r.err);
      if (okN === 1) { const want = wi >= 0 ? ((round + wi) % 2 === 0 ? 'ok' : 'no') : ((round + mi) % 2 === 1 ? 'ok' : 'no'); if (a.st !== want) bad.push(`round ${round}: 성공 답과 실제 상태가 다름`); }
    }
    web.kill();
    assert.deepEqual(bad, [], bad.length + '건:\n' + bad.slice(0, 6).join('\n'));
  }
  console.log(`ids ⑥ 웹+MCP 동시 결정 ok — ${WEB_ROUNDS}회`);

  // ---- ⑦ 반쯤 쓰인 줄: 오래 사는 읽는 쪽의 기록이 실제 로그와 같음 ----
  {
    const STORE = JSON.stringify(path.join(ROOT, 'server', 'store.js'));
    const writers = [0, 1, 2].map((i) => new Promise((res) => {
      const cp = spawn(process.execPath, ['-e', `const s=require(${STORE});for(let i=0;i<300;i++)s.append({k:'hook',ev:'partial',info:'y'.repeat(3000)+i});`], { env: { ...base, ...claude('local_pw' + i) } });
      cp.on('exit', res);
    }));
    let done = false; Promise.all(writers).then(() => { done = true; });
    while (!done) { store.readEvents(); await new Promise((r) => setImmediate(r)); }
    const mine = store.readEvents().filter((e) => e.ev === 'partial').length;
    const fresh = Number(spawnSync(process.execPath, ['-e', `console.log(require(${STORE}).readEvents().filter((e)=>e.ev==='partial').length)`], { env: base, encoding: 'utf8' }).stdout.trim());
    assert.equal(fresh, 900);
    assert.equal(mine, 900, '오래 사는 읽는 쪽이 반쯤 쓰인 줄 때문에 다르게 셈: ' + mine);
  }
  console.log('ids ⑦ 반쯤 쓰인 줄 ok');

  procs.forEach((p) => p.kill());
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true });
  console.log('ids ok');
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); console.error('home:', home); process.exit(1); });
