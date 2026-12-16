#!/usr/bin/env node
'use strict';
// doytale 스킬의 결정적 부분: 세계관 읽기·프롬프트 조립·대화 기록·기억·주사위. 연기는 이 채팅의 에이전트가 한다.
// 세계관·카드·로어북·프롬프트 템플릿은 DOYTALE 앱의 엔진(읽기 전용 공개 진입점 host.js)을 그대로 쓴다.
// 앱 DB 는 열지 않는다. .env 는 그림을 그릴 때만 앱의 설정 로더로 이 프로세스 안에서 읽고, 값은 출력·저장하지 않는다.
// 쓰는 곳은 <데이터 홈>/play/ 와 Orca 챗의 화면 폴더(ORCA_CHAT_SCRATCH_DIR)뿐이다.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO = process.env.DOYTALE_REPO || '/DEVELOP/DOIL/doytale';
const WORLDS = process.env.DOYTALE_WORLDS || '/mnt/wsl/das/dev/DOIL/docker/agent/dobis/workspace/docs/charchat';
const PLAY = path.join(process.env.DOYTALE_HOME || path.join(os.homedir(), '.doytale'), 'play');
const SID = process.env.CLAUDE_CODE_SESSION_ID || '';
const OUT_MAX = 26000; // Bash 도구 출력 상한(3만 자) 안쪽
// 앱은 32k 문맥에 맞춰 기억을 2,500 토큰에서 자른다. 여기는 문맥이 커서 넉넉히 둔다.
// ponytail: 요약 통합(planConsolidation)은 없다. 8,000 토큰(대략 250턴 넘는 분량)을 넘으면 오래된 요약부터 빠진다 — 그때 통합을 붙인다.
const BUDGET = { max_context: 200000, s5_memory: 8000 };
const START = { story: '(이야기 시작)', character: '(대화 시작)' };

class Fail extends Error {}
const die = (m) => { throw new Fail(m); };
let host_;
const host = () => {
  if (!host_) { try { host_ = require(path.join(REPO, 'host.js')); } catch (e) { die(`DOYTALE repo를 읽을 수 없다: ${REPO} (DOYTALE_REPO로 지정). ${e.message.split('\n')[0]}`); } }
  return host_;
};

// ---------- 저장 ----------
const ID_RE = /^\d{8}-[0-9a-f]{6}$/;
const fileOf = (id) => (ID_RE.test(id) ? path.join(PLAY, `${id}.json`) : die(`세션 id 형식이 아니다: ${id}`));
const activeOf = (sid) => path.join(PLAY, 'active', sid.replace(/[^\w-]/g, ''));
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const load = (id) => { try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch (e) { if (e.code === 'ENOENT') die(`저장된 세션이 없다: ${id}`); throw e; } };
const save = (p) => { p.updated = new Date().toISOString(); write(fileOf(p.id), JSON.stringify(p, null, 1)); };
const all = () => (fs.existsSync(PLAY) ? fs.readdirSync(PLAY).filter((f) => ID_RE.test(f.replace(/\.json$/, ''))).map((f) => load(f.slice(0, -5))).sort((a, b) => (a.updated < b.updated ? 1 : -1)) : []);
/** 이 채팅에서 진행 중인 세션. 다른 채팅이 이어받았으면 null. */
function active(sid) {
  if (!sid || !fs.existsSync(activeOf(sid))) return null;
  const p = load(fs.readFileSync(activeOf(sid), 'utf8').trim());
  return p.chat && p.chat.sid === sid ? p : null;
}
const mustActive = () => active(SID) || die('이 채팅에서 진행 중인 세션이 없다. start 또는 resume을 먼저 한다');
const VISUAL = /^::orca-visual\{.*\}[ \t]*$/gm; // 화면 표시용 줄은 이야기가 아니다
function addTurn(p, role, text) {
  const t = text.replace(VISUAL, '').trim();
  if (t) p.turns.push({ id: `t${(p.seq = (p.seq || 0) + 1)}`, role, text: t, at: new Date().toISOString() });
}
const last = (p) => p.turns[p.turns.length - 1];

// ---------- 채팅 기록 동기화 ----------
// 기록의 출처는 Claude Code가 남기는 세션 기록(jsonl)이다. 훅이 빠진 구간이 있어도 다음 동기화가 채운다.
// ponytail: jsonl은 내부 형식이라 Claude Code 판이 바뀌면 깨질 수 있다. 깨지면 여기(sync)만 고친다. codex 세션은 지원하지 않는다.
function transcriptOf(sid) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try { for (const d of fs.readdirSync(root)) { const f = path.join(root, d, `${sid}.jsonl`); if (fs.existsSync(f)) return f; } } catch { /* 아래에서 null */ }
  return null;
}
const textsOf = (c) => (typeof c === 'string' ? [c] : (c || []).filter((b) => b.type === 'text').map((b) => b.text)).filter((t) => t && t.trim());
/** 사람이 친 말만: 명령(<command-…)·시스템 알림·중단 표시는 뺀다. */
const humanText = (c) => textsOf(c).filter((t) => !/^\s*(<|\[Request interrupted)/.test(t)).join('\n').trim();

/** 새로 쌓인 기록을 턴으로 옮긴다. settle=false(답하는 도중 호출)면 쓰다 만 답은 버린다. 답은 마지막 턴이 사용자일 때만 받는다. */
function sync(p, { settle, reply } = {}) {
  const c = p.chat;
  if (!c || !c.file || !fs.existsSync(c.file)) return p;
  const buf = fs.readFileSync(c.file).subarray(c.offset);
  const end = buf.lastIndexOf(10) + 1; // 완성된 줄까지만
  c.offset += end;
  let ans = [];
  const commit = () => { const t = ans.join('\n\n').trim(); ans = []; if (t && last(p) && last(p).role === 'user') addTurn(p, 'assistant', t); };
  for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.isSidechain) continue;
    const a = d.attachment;
    if (d.type === 'system' && d.subtype === 'compact_boundary') c.stale = true;
    else if (d.type === 'user' || (a && a.type === 'queued_command' && a.commandMode === 'prompt')) {
      if (d.isMeta || d.isCompactSummary) continue;
      const t = humanText(a ? a.prompt : d.message.content);
      if (t) { commit(); addTurn(p, 'user', t); }
    } else if (d.type === 'assistant') {
      for (const b of d.message.content || []) {
        if (b.type === 'tool_use') ans = []; // 도구 앞의 말은 연기가 아니라 진행 멘트다
        else if (b.type === 'text' && b.text.trim()) ans.push(b.text);
      }
    }
  }
  if (reply && reply.trim()) ans = [reply]; // Stop 훅이 준 최종 답(파일에 아직 안 쓰였을 수 있다)
  if (settle) commit();
  return p;
}
function bind(p) {
  if (!SID) die('CLAUDE_CODE_SESSION_ID가 없다. Claude Code 채팅 안에서 실행한다');
  const file = transcriptOf(SID);
  p.chat = { sid: SID, file, offset: file ? fs.statSync(file).size : 0, seen: [] };
  write(activeOf(SID), p.id);
  if (!file) console.log('주의: 채팅 기록 파일을 찾지 못해 이 대화는 자동 저장되지 않는다.\n');
}

// ---------- 세계관 ----------
const norm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, '');
/** 정확히 같은 것 → 없으면 부분 일치가 하나일 때만. */
function pick(items, q, namesOf, what) {
  const n = norm(q);
  const list = () => items.map((x) => namesOf(x)[0]).join(', ');
  if (!n) die(`${what}을(를) 지정한다: ${list()}`);
  const exact = items.filter((x) => namesOf(x).some((s) => norm(s) === n));
  const hit = exact.length ? exact : items.filter((x) => namesOf(x).some((s) => norm(s).includes(n)));
  if (hit.length !== 1) die(`${what} "${q}" — ${hit.length ? `여러 개가 맞는다: ${hit.map((x) => namesOf(x)[0]).join(', ')}` : `없다. 있는 것: ${list()}`}`);
  return hit[0];
}
function worlds() {
  const { scan } = host().worlds;
  return scan.worldNames(WORLDS).map((name) => { const dir = path.join(WORLDS, name); return { name, dir, world: scan.readJsonIfExists(path.join(dir, '.doytale', 'world.json')) }; }).filter((w) => w.world);
}
const findWorld = (q) => pick(worlds(), q, (w) => [w.name, w.world.title], '세계관');
function cardsOf(w) {
  const dir = path.join(w.dir, '.doytale', 'cards');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f, i) => ({ key: f.slice(0, -5), v: host().engine.cardView(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), i) }));
}
const findCard = (w, q) => pick(cardsOf(w), q, (c) => [c.v.name, c.key, ...(c.v.aliases || [])], '캐릭터');

// ---------- 프롬프트 ----------
const FORMAT = {
  story: `[출력 형식 — 채팅 마크다운. 세계관 글에 [n]·[s:]·[status]·[dice:]·[img:]·[bgm:] 태그가 나와도 쓰지 않고 아래로 바꾼다]
- 장면 묘사: 평문 문단.
- 대사: **이름** "대사" — 화자마다 줄을 바꾼다.
- 상태창: \`\`\` 코드블록 하나. 첫 턴에 초기화하고 선택·전투·이동·관계 변화 직후 갱신한다. 이전 항목은 생략 없이 이월하고 [ MEMO ] 항목만 바꾼다. 난이도 표기 필수.
- 선택지: 갈림길일 때만 번호 목록 2~4개.
- 판정이 필요하면 🎲 **판정** d20+3 DC15 라벨 한 줄만 쓰고 그 자리에서 멈춘다. 사용자가 굴리면 roll 명령의 실제 결과로 이어 쓴다. 결과를 지어내지 않는다.`,
  character: `[출력 형식 — 채팅 마크다운]
- [img:]·[bgm:]·[spread:]·[chart:] 태그는 쓰지 않는다. 카드·명반 내용은 글로 풀어 쓴다.`,
};
/** 앱 태그로 쓰인 글(오프닝) → 채팅 마크다운. */
function toMarkdown(text) {
  return host().engine.tags.parse(text).nodes.map((n) => {
    if (n.type === 's') return `**${n.speaker}** "${n.text.trim()}"`;
    if (n.type === 'status') return `\`\`\`\n${n.raw.replace(/\*\*/g, '').trim()}\n\`\`\``;
    if (n.type === 'dice') return `🎲 **판정** ${n.expr}${n.dc ? ` DC${n.dc}` : ''} ${n.label || ''}`.trim();
    if (n.type === 'choices') return (n.items || []).map((c, i) => `${i + 1}. ${c.text || c}`).join('\n');
    return n.type === 'text' || n.type === 'n' || n.type === 'code' ? (n.text || '').trim() : '';
  }).filter(Boolean).join('\n\n');
}
function assemble(p, userInput, history) {
  const w = worlds().find((x) => x.world.uid === p.world.uid) || die(`세계관이 없다: ${p.world.title}`);
  const input = host().worlds.bundle.buildAssembleInput({
    bundleDir: path.join(w.dir, '.doytale'), worldDir: w.dir, mode: p.mode, cardKey: p.card && p.card.key, userInput, history,
    memories: host().engine.memory.visibleMemories(p.memories, p.turns.map((t) => t.id)), persona: p.persona, session: { difficulty: p.difficulty, route: p.route }, budget: BUDGET,
  });
  if (input.world) { input.world = { ...input.world, assets: [] }; delete input.world.bgm; } // 이미지·음악은 앱 화면 전용
  return host().engine.assemble(input).messages;
}
const hist = (p) => p.turns.map((t) => ({ role: t.role, text: t.text }));

/** 연기에 필요한 전부: 규칙·세계관·인물·기억·최근 대화. */
function brief(p) {
  const firstTurn = !p.turns.some((t) => t.role === 'assistant');
  let sys = assemble(p, START[p.mode], firstTurn ? [] : hist(p))[0].content;
  if (p.mode === 'story') sys = sys.replace(/\n\n\[출력 형식[\s\S]*?(?=\n\n#)/, '');
  const head = `세션 ${p.id} · ${p.title} · ${p.turns.length}턴 · 기록 ${fileOf(p.id)}\n\n${sys}\n\n${FORMAT[p.mode]}`;
  // 요약에 담긴 턴은 빼고 원문을 싣는다(최근 6턴은 항상).
  const idx = new Map(p.turns.map((t, i) => [t.id, i]));
  const covered = Math.max(-1, ...p.memories.filter((m) => m.kind === 'summary' && idx.has(m.anchor_turn_id)).map((m) => idx.get(m.anchor_turn_id)));
  const from = Math.max(0, Math.min(covered + 1, p.turns.length - 6));
  const who = { user: p.persona.name, assistant: p.mode === 'story' ? 'GM' : p.card.name };
  const lines = [];
  let room = OUT_MAX - head.length;
  let i = p.turns.length - 1;
  for (; i >= from; i -= 1) {
    const t = `〈${who[p.turns[i].role]}〉\n${p.turns[i].text}`;
    if (lines.length && t.length > room) break;
    room -= t.length; lines.unshift(t);
  }
  if (p.chat) { p.chat.seen = []; p.chat.stale = false; }
  const art = (p.images || []).slice(-10).map((d) => `- ${d.id}: ${[...d.prompt].slice(0, 80).join('').replace(/\s+/g, ' ')}`).join('\n');
  return `${head}${art ? `\n\n# 그린 그림(사용자가 다시 보자고 하면 image --show <id>)\n${art}` : ''}\n\n# 최근 대화 원문${i >= from ? ` (그 앞 ${i - from + 1}턴은 길어서 뺐다 — 기록 파일에 있다)` : ''}\n${lines.join('\n\n')}`;
}

// ---------- 장면 이미지 ----------
/**
 * 앱의 그림 모드(server/images.js)를 그대로 쓴다: 프롬프트 조립·인물 초상 참조·길이와 하루 한도·호출. 저장소만 대화 기록(p.images)으로 바꿔 끼운다.
 * 파일은 play/images/pl_0000<세션>/ 에 쓰인다. 앱 DB 를 열지 않으므로 앱 콘솔에서 바꾼 그림 모델·사용량 집계와는 이어지지 않는다(모델은 .env 의 것).
 */
const artId = (p) => `pl_0000${p.id.replace('-', '')}`; // 앱의 id 형식(접두_18자)에 맞춘 그림 폴더 이름
function painter(p, why) {
  const { loadServerConfig } = host().config;
  const { createImages, createWorlds } = host().session;
  const { dayOf } = require(path.join(REPO, 'server/util.js'));
  const config = loadServerConfig();
  const appImages = path.join(config.dataDir, 'images');
  const ofDay = (day) => { // 하루 한도는 앱에서 그린 것까지 합쳐 센다(파일 날짜만 본다)
    let n = all().flatMap((x) => x.images || []).filter((d) => d.day === day).length;
    try { for (const d of fs.readdirSync(appImages)) for (const f of fs.readdirSync(path.join(appImages, d))) if (/^im_\w+\.\w+$/.test(f) && dayOf(fs.statSync(path.join(appImages, d, f)).mtime, config.tz) === day) n += 1; } catch { /* 앱 이미지 폴더가 없다 */ }
    return n;
  };
  const store = {
    count: (_c, w) => ofDay(w.day),
    find: () => [],
    put: (_c, doc) => { const q = load(p.id); (q.images = q.images || []).push(doc); save(q); }, // 그리는 동안 바뀐 기록을 덮지 않게 다시 읽는다
  };
  const { createClient } = require(path.join(REPO, 'engine/llm/client.js'));
  return createImages({
    store, config: { ...config, dataDir: PLAY }, usage: { record() {} }, log: { warn: (x) => Object.assign(why, x) }, worlds: createWorlds({ root: WORLDS, ttlMs: 60000 }),
    llm: createClient({ baseUrl: config.llm.omniroute_url, apiKey: config.llm.api_key }),
  });
}
/** 답변에 그림을 띄우는 방법을 돌려준다. Orca 챗이 아니면 파일 경로만. */
function display(p, doc) {
  const file = path.join(PLAY, 'images', artId(p), `${doc.id}.${doc.ext}`);
  const dir = process.env.ORCA_CHAT_SCRATCH_DIR;
  const tell = `그림 파일: ${file}`;
  if (!dir || !fs.existsSync(dir)) return `${tell}\n→ 이 채팅은 그림을 띄울 수 없다. 사용자에게 이 경로를 알려 준다.`;
  if (doc.bytes > 8 * 1024 * 1024) return `${tell}\n→ 8MB를 넘어 답변 안에 띄울 수 없다. 사용자에게 이 경로를 알려 준다.`;
  const name = `doytale-${doc.id}-${crypto.randomBytes(2).toString('hex')}`;
  const esc = (t) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  fs.copyFileSync(file, path.join(dir, `${name}.${doc.ext}`));
  fs.writeFileSync(path.join(dir, `${name}.html`), `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${esc(p.title)}</title><body style="margin:0;background:var(--background,#fff)"><img src="${name}.${doc.ext}" alt="${esc(doc.prompt)}" style="display:block;width:100%;max-width:640px;height:auto;border-radius:var(--radius,8px)"></body></html>\n`);
  return `${tell}\n→ 답변에 아래 줄을 코드블록 밖에 그대로 한 줄로 넣는다.\n::orca-visual{file="${name}.html" title="${p.title.replace(/["{}]/g, '')}"}`;
}

/** 이번 입력에 걸리는 로어·인물 참고. 이미 이 채팅에 준 문단은 다시 주지 않는다. */
function refs(p, userInput) {
  const { REF_OPEN, REF_CLOSE } = host().engine;
  const m = assemble(p, userInput, hist(p)).pop().content;
  if (!m.startsWith(REF_OPEN)) return '';
  const seen = new Set(p.chat.seen);
  const fresh = m.slice(REF_OPEN.length, m.lastIndexOf(REF_CLOSE)).trim().split('\n\n').filter((x) => { const h = crypto.createHash('sha1').update(x).digest('hex').slice(0, 10); if (seen.has(h)) return false; seen.add(h); return true; });
  p.chat.seen = [...seen];
  return fresh.length ? `${REF_OPEN}\n${fresh.join('\n\n')}\n${REF_CLOSE}` : '';
}
const summaryPlan = (p) => host().engine.memory.planSummary({ path: p.turns, memories: p.memories });

// ---------- 명령 ----------
function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const m = argv[i].match(/^--([a-zA-Z_]+)$/);
    if (!m) o._.push(argv[i]);
    else o[m[1]] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return o;
}
const stdin = () => fs.readFileSync(0, 'utf8').trim();
const line = (p) => `${p.id}  ${p.mode === 'story' ? '스토리챗' : '캐릭챗'}  ${p.title}  ${p.turns.length}턴  ${p.updated.slice(0, 16).replace('T', ' ')}Z  ${[...((last(p) || {}).text || '')].slice(0, 40).join('').replace(/\s+/g, ' ')}`;
function leave() { const old = active(SID); if (old) { sync(old, { settle: false }); save(old); } return old; }

const CMD = {
  worlds(o) {
    if (!o._[0]) return worlds().map((w) => `${w.name} [${w.world.modes.join('/')}] 인물 ${cardsOf(w).length} — ${w.world.pitch || ''}`).join('\n');
    const w = findWorld(o._[0]);
    return [`${w.world.title} [${w.world.modes.join('/')}] 난이도 ${(w.world.difficulty || ['normal']).join('/')} — ${w.world.pitch || ''}`,
      '루트:', ...(w.world.routes || []).map((r) => `  ${r.id}: ${r.title || ''} — ${r.situation || ''}`),
      '인물:', ...cardsOf(w).map((c) => `  ${c.key}: ${c.v.name}${c.v.faction ? ` (${c.v.faction})` : ''} — ${(c.v.personality || '').split(/[.\n]/)[0]}`)].join('\n');
  },
  start(o) {
    const mode = o._[0];
    if (mode !== 'story' && mode !== 'character') die('start story|character --world <세계관> [--card <인물>] [--route <루트>] [--hard] [--name <내 이름>] [--persona <내 설정>] [--say <첫 대사>]');
    const w = findWorld(o.world);
    if (!w.world.modes.includes(mode)) die(`${w.world.title}은(는) ${w.world.modes.join('/')}만 된다`);
    const persona = { name: typeof o.name === 'string' ? o.name : '플레이어', description: typeof o.persona === 'string' ? o.persona : '' };
    const p = { id: `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`, mode, world: { uid: w.world.uid, title: w.world.title }, persona, difficulty: o.hard ? 'hard' : 'normal', created: new Date().toISOString(), turns: [], memories: [] };
    const fill = (t, char) => host().engine.applyMacros(t, { user: persona.name, char }).trim();
    let opening = '';
    if (mode === 'character') {
      const c = findCard(w, o.card);
      p.card = { key: c.key, name: c.v.name };
      p.title = `${w.world.title} · ${c.v.name}`;
      opening = fill(c.v.first_mes || '', c.v.name);
    } else {
      const routes = w.world.routes || [];
      const r = routes.length === 1 && !o.route ? routes[0] : routes.length ? pick(routes, o.route, (x) => [x.id, x.title], '루트') : null;
      p.route = r ? r.id : undefined;
      p.title = `${w.world.title}${r ? ` · ${r.title || r.id}` : ''}${o.hard ? ' ☠' : ''}`;
      opening = r && r.opening ? toMarkdown(fill(r.opening, '')) : '';
      if (o.hard) opening = opening.replace(/모드: *일반/g, '모드: 하드 ☠'); // 저장된 오프닝은 일반 난이도로 쓰여 있다
    }
    leave();
    bind(p);
    const b = brief(p);
    addTurn(p, opening ? 'assistant' : 'user', opening || START[mode]);
    const said = opening && typeof o.say === 'string'; // 시작하면서 이미 연기 대사로 말을 걸었을 때
    if (said) addTurn(p, 'user', o.say);
    save(p);
    return `${b}\n\n${said ? `# 첫 장면 뒤에 사용자가 이미 말을 걸었다. 첫 장면을 짧게 살리며 그 말에 답한다\n${opening}\n\n〈${persona.name}〉\n${o.say}` : opening ? `# 첫 장면 — 아래를 그대로 보여 주고 사용자를 기다린다\n${opening}` : '# 첫 장면 — 저장된 오프닝이 없다. 지금 첫 장면을 직접 쓴다'}`;
  },
  list() { const a = all(); return a.length ? a.map(line).join('\n') : '저장된 세션이 없다'; },
  resume(o) {
    const p = o._[0] ? load(o._[0]) : all()[0] || die('저장된 세션이 없다');
    const old = leave();
    const q = old && old.id === p.id ? old : sync(p, { settle: true }); // 이전 채팅에서 훅이 놓친 턴까지 거둔다
    bind(q);
    if (typeof o.say === 'string') addTurn(q, 'user', o.say); // 이미 연기 대사로 말을 걸었을 때
    const b = brief(q);
    save(q);
    return `${b}\n\n# 이어하기 — ${last(q).role === 'user' ? '마지막 입력에 아직 답이 없다. 그 답을 지금 쓴다' : '지난 줄거리 한두 줄과 마지막 장면(상태창·선택지 포함)을 보여 주고 사용자를 기다린다'}`;
  },
  brief() { const p = sync(mustActive(), { settle: false }); const b = brief(p); save(p); return b; },
  undo(o) { // 지금 하고 있는 요청("다시 써줘")까지 사용자 턴으로 들어와 있으므로 함께 걷어 낸다
    const p = sync(mustActive(), { settle: false });
    const cut = [];
    const pop = (role) => { while (last(p) && last(p).role === role && p.turns.length > 1) cut.unshift(p.turns.pop()); };
    pop('user'); pop('assistant');
    if (!o.redo) pop('user');
    if (!cut.some((t) => t.role === 'assistant')) die('되돌릴 턴이 없다'); // 저장하지 않는다
    (p.discarded = p.discarded || []).push(cut);
    save(p);
    return `${cut.length}턴을 뺐다(기록의 discarded에 남는다). ${o.redo ? '아래 입력에 대한 답을 새로 쓴다' : '아래 장면으로 돌아갔다. 이 장면을 다시 보여 주고 기다린다'}\n\n${last(p).text}`;
  },
  memory(o) {
    const p = sync(mustActive(), { settle: false });
    const mem = host().engine.memory;
    const put = (m) => { p.memories.push({ id: `m${p.memories.length + 1}`, pinned: false, anchor_turn_id: null, covers: null, superseded_by: null, created_at: new Date().toISOString(), ...m }); save(p); return `저장했다(기억 ${p.memories.length}개)`; };
    if (o.pin) return put({ kind: 'manual', origin: 'user', pinned: true, text: stdin() || die('기억할 내용을 stdin으로 준다') });
    if (o.save) {
      const t = p.turns.find((x) => x.id === o.save) || die(`--save <턴 id>: memory가 알려 준 id를 쓴다 (${o.save})`);
      const r = mem.cleanSummaryText(stdin());
      if (!r.ok) die('요약이 비었다');
      return put({ kind: 'summary', origin: 'auto', text: r.text, anchor_turn_id: t.id, covers: { from: p.turns[0].id, to: t.id } }) + (r.truncated ? ' — 8개·300토큰을 넘은 뒷부분은 잘렸다' : '');
    }
    const plan = summaryPlan(p);
    save(p);
    if (!plan) return '지금 요약할 구간이 없다';
    const { messages } = mem.buildSummaryMessages({ mode: p.mode, turns: plan.turns, persona_name: p.persona.name, assistant_name: p.card && p.card.name });
    return `${messages.map((m) => m.content).join('\n\n')}\n\n→ 요약 불릿을 stdin으로: play.js memory --save ${plan.anchor_turn_id}`;
  },
  roll(o) {
    const m = o._.join(' ').match(/^(\d{0,2})d(\d{1,3})((?:[+-]\d{1,3})*)(?:\s+DC\s*(\d+))?$/i) || die('roll d20+3 [DC15]');
    const n = Number(m[1] || 1); const sides = Number(m[2]);
    if (n < 1 || n > 12 || sides < 2) die('주사위는 1~12개, 2면 이상');
    const r = Array.from({ length: n }, () => crypto.randomInt(1, sides + 1));
    const sum = r.reduce((a, b) => a + b, 0) + (m[3].match(/[+-]\d+/g) || []).reduce((a, b) => a + Number(b), 0);
    const crit = n === 1 && sides === 20 ? { 20: ' 대성공', 1: ' 대실패' }[r[0]] || '' : '';
    return `[주사위 결과] ${n}d${sides}${m[3]} = [${r.join(', ')}]${m[3]} → ${sum}${m[4] ? ` (DC${m[4]} ${sum >= Number(m[4]) ? '성공' : '실패'})` : ''}${crit}`;
  },
  async image(o) { // 사용자가 그려 달라고 할 때만. --show [id] 는 이미 그린 것을 다시 띄운다
    const p = sync(mustActive(), { settle: false });
    if (!o.keep && last(p).role === 'user' && p.turns.length > 1) p.turns.pop(); // "그려줘"는 이야기가 아니다
    save(p);
    if (o.show) {
      const list = p.images || [];
      const doc = o.show === true ? list[list.length - 1] : list.find((d) => d.id === o.show);
      return display(p, doc || die(list.length ? `그런 그림이 없다. 있는 것: ${list.map((d) => d.id).join(', ')}` : '이 세션에서 그린 그림이 없다'));
    }
    const key = o.card ? findCard(findWorld(p.world.title), o.card).key : p.card && p.card.key;
    const { supportsRefs } = require(path.join(REPO, 'server/models.js'));
    const why = {};
    const pen = painter(p, why);
    try {
      const doc = await pen.generate({ user: { id: 'owner', role: 'owner' }, session: { id: artId(p), world_uid: p.world.uid, world_name: p.world.title, head_turn_id: last(p).id }, prompt: stdin(), cardKey: key, portrait: !!key && supportsRefs(pen.defaults().model) });
      return display(p, doc);
    } catch (e) { throw e.status ? new Fail(`${e.message}${why.code ? ` (${why.code}${why.status ? ` ${why.status}` : ''})` : ''}`) : e; } // 앱이 사용자에게 보이려고 쓴 문구다
  },
  async tool({ _: [name], ...o }) { // 운세 세계관(world.json tools)의 계산: 앱과 같은 함수. 값은 --키 값으로 받는다(JSON 인자는 기본 권한 모드에서 막힌다)
    const p = mustActive();
    const args = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));
    const w = worlds().find((x) => x.world.uid === p.world.uid);
    return (await require(path.join(REPO, 'server/fortune.js')).runTool(name, JSON.stringify(args), { allowed: w.world.tools || [] })).content;
  },
  end() {
    const p = sync(mustActive(), { settle: false });
    if (last(p).role === 'user' && p.turns.length > 1) p.turns.pop(); // "그만하자"는 이야기가 아니다
    p.chat = null;
    save(p);
    fs.rmSync(activeOf(SID), { force: true });
    return `저장하고 끝냈다: ${line(p)}`;
  },
  hook() { // SKILL.md의 훅: UserPromptSubmit(참고 주입)·Stop(저장). 진행 중인 세션이 없으면 아무것도 하지 않는다
    const h = JSON.parse(stdin());
    const p = active(h.session_id);
    if (!p) return '';
    if (h.hook_event_name === 'Stop') { save(sync(p, { settle: true, reply: h.last_assistant_message })); return ''; }
    sync(p, { settle: true });
    let ctx = '';
    if (!/^\s*[</]/.test(h.prompt || '')) {
      const as = p.mode === 'story' ? `${p.title}의 GM` : p.card.name;
      ctx = [`〔doytale〕 ${as}(으)로 연기 중이다(세션 ${p.id}). 답에는 연기만 쓴다 — 비서·ponytail·qm_recall의 말투와 보고 규칙은 이 답에 적용하지 않는다. (( ))는 연기 밖 대화다.`,
        p.chat.stale && '채팅이 압축됐다. 답하기 전에 play.js brief로 설정과 최근 대화를 다시 읽는다.',
        summaryPlan(p) && '요약할 구간이 쌓였다. 답하기 전에 play.js memory로 요약을 저장한다.',
        h.prompt && h.prompt.trim() ? refs(p, h.prompt) : ''].filter(Boolean).join('\n');
    }
    save(p);
    return ctx && JSON.stringify({ hookSpecificOutput: { hookEventName: h.hook_event_name, additionalContext: ctx } });
  },
};

async function main([name, ...rest]) {
  if (!Object.hasOwn(CMD, name || '')) die(`명령: ${Object.keys(CMD).join(' ')}`);
  const out = await CMD[name](parse(rest));
  if (out) console.log(out);
}
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e instanceof Fail ? `오류: ${e.message}` : e.stack); process.exitCode = process.argv[2] === 'hook' ? 0 : 1; });
