'use strict';
// 실행: node scripts/test_play.js — 가짜 세계관·가짜 채팅 기록·임시 홈으로 저장→이어하기→되돌리기→요약을 확인한다.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'doytale-test-'));
process.on('exit', () => fs.rmSync(T, { recursive: true, force: true }));
const put = (f, x) => { fs.mkdirSync(path.dirname(path.join(T, f)), { recursive: true }); fs.writeFileSync(path.join(T, f), typeof x === 'string' ? x : JSON.stringify(x)); };
const card = (name, role, on) => ({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} 설명문`, personality: '', scenario: '', mes_example: '', first_mes: `*웃는다* {{user}}, 나는 ${name}.`, system_prompt: '', post_history_instructions: '', alternate_greetings: [], extensions: { 'doytale/role': role, 'doytale/active_default': on } } });
put('worlds/숲/synopsis.md', '# 숲');
put('worlds/숲/.doytale/world.json', { uid: 'uid-forest-1', title: '숲', modes: ['story', 'character'], brief: '숲 이야기', rules: '규칙', routes: [{ id: 'r1', title: '입구', opening: '[n]{{user}}는 숲에 섰다.[/n]\n[s:길잡이]어서 와.[/s]\n[status]\n체력 10\n[/status]\n[choices]\n1. 들어간다\n2. 돌아간다\n[/choices]' }, { id: 'r2', title: '강가', prologue: '강에서 시작' }], bgm: {} });
put('worlds/숲/.doytale/cards/guide.json', card('길잡이', 'guide', true));
put('worlds/숲/.doytale/cards/wolf.json', card('늑대왕', 'npc', false));
put('worlds/숲/.doytale/lorebook.json', { entries: [{ id: 1, keys: ['은빛호수'], content: '은빛호수에는 문이 있다.', enabled: true, insertion_order: 1, extensions: {} }] });

for (const k of Object.keys(process.env)) if (/^(OMNIROUTE|DOYTALE)_/.test(k)) delete process.env[k]; // 진짜 설정이 섞이지 않게
const play = (sid, args, input = '') => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'play.js'), ...args], { input, encoding: 'utf8', env: { ...process.env, DOYTALE_HOME: `${T}/home`, DOYTALE_WORLDS: `${T}/worlds`, CLAUDE_CONFIG_DIR: `${T}/cfg`, CLAUDE_CODE_SESSION_ID: sid, ORCA_CHAT_SCRATCH_DIR: args[0] === 'image' && sid === 's6' ? `${T}/chat` : '' } });
  return { out: r.stdout, err: r.stderr, code: r.status };
};
const ok = (...a) => { const r = play(...a); assert.strictEqual(r.code, 0, r.err); return r.out; };
const log = (sid, ...rows) => { const f = `${T}/cfg/projects/p/${sid}.jsonl`; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); };
const U = (t, x) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t }] }, ...x });
const A = (...b) => ({ type: 'assistant', message: { role: 'assistant', content: b.map((t) => (t === 'TOOL' ? { type: 'tool_use', name: 'Bash' } : { type: 'text', text: t })) } });
const hook = (sid, ev, x) => ok(sid, ['hook'], JSON.stringify({ session_id: sid, hook_event_name: ev, ...x }));
const doc = (id) => JSON.parse(fs.readFileSync(`${T}/home/play/${id}.json`, 'utf8'));
const turns = (id) => doc(id).turns.map((t) => `${t.role[0]}:${t.text}`);
const idOf = (out) => out.match(/세션 (\S+)/)[1];

// 스토리챗: 오프닝이 앱 태그가 아니라 마크다운으로 나오고 한 번만 저장된다
log('s1', U('<command-name>/doytale</command-name>'));
let out = ok('s1', ['start', 'story', '--world', '숲', '--route', '입구', '--name', '도일']);
const id = idOf(out);
assert.match(out, /\*\*길잡이\*\* "어서 와\."/); assert.match(out, /1\. 들어간다/); assert.match(out, /```\n체력 10\n```/); assert.match(out, /도일는? 숲에|도일은 숲에/);
assert.doesNotMatch(out.split('# 첫 장면')[1], /\[(n|s:|status|choices)/);
log('s1', A('TOOL'), A('오프닝 표시')); hook('s1', 'Stop', { last_assistant_message: '오프닝 표시' });
assert.strictEqual(turns(id).length, 1);

// 훅: 로어는 걸릴 때 한 번만 들어가고, 명령·알림은 이야기로 저장되지 않는다
let h = hook('s1', 'UserPromptSubmit', { prompt: '은빛호수로 간다' });
assert.match(h, /은빛호수에는 문이 있다/);
log('s1', U('은빛호수로 간다'), A('잠깐 확인', 'TOOL'), A('호수가 빛난다')); hook('s1', 'Stop', { last_assistant_message: '호수가 빛난다' });
h = hook('s1', 'UserPromptSubmit', { prompt: '은빛호수를 본다' });
assert.match(h, /연기 중/); assert.doesNotMatch(h, /문이 있다/);
log('s1', U('은빛호수를 본다'), A('물결이 인다'), U('<task-notification>x'), U('메타', { isMeta: true })); // Stop 훅이 빠진 경우
assert.strictEqual(hook('다른채팅', 'UserPromptSubmit', { prompt: '안녕' }), '');
hook('s1', 'UserPromptSubmit', { prompt: '/compact' });
assert.deepStrictEqual(turns(id).slice(1), ['u:은빛호수로 간다', 'a:호수가 빛난다', 'u:은빛호수를 본다', 'a:물결이 인다']);

// 압축되면 다음 입력에서 brief를 요구하고, brief 뒤에는 로어를 다시 준다
log('s1', { type: 'system', subtype: 'compact_boundary' }, U('요약본', { isCompactSummary: true }));
assert.match(hook('s1', 'UserPromptSubmit', { prompt: '걷는다' }), /압축/);
assert.match(ok('s1', ['brief']), /물결이 인다/);
assert.match(hook('s1', 'UserPromptSubmit', { prompt: '은빛호수' }), /문이 있다/);

// 다시 쓰기·되돌리기
log('s1', U('다시 써줘')); ok('s1', ['undo', '--redo']);
assert.strictEqual(turns(id).pop(), 'u:은빛호수를 본다');
log('s1', A('TOOL'), A('안개가 낀다')); hook('s1', 'Stop', { last_assistant_message: '안개가 낀다' });
assert.strictEqual(turns(id).pop(), 'a:안개가 낀다');
log('s1', U('한 턴 되돌려')); ok('s1', ['undo']);
assert.strictEqual(turns(id).pop(), 'a:호수가 빛난다');
assert.strictEqual(doc(id).discarded.length, 2);

// 훅 없이 쌓인 턴도 다른 채팅에서 이어할 때 거둔다. 이어받은 뒤 옛 채팅의 훅은 기록하지 않는다
log('s1', U('문을 연다'), A('문이 열린다')); log('s2', U('이어하자'));
out = ok('s2', ['resume', id]);
assert.match(out, /문이 열린다/);
hook('s1', 'Stop', { last_assistant_message: '옛 채팅' });
assert.strictEqual(turns(id).pop(), 'a:문이 열린다');

// 요약: 쌓이면 알리고, 저장한 뒤에는 원문 대신 요약이 실린다. 고정 기억도 실린다
for (let i = 0; i < 14; i += 1) log('s2', U(`행동${i}번`), A(`결과${i}번`));
assert.match(hook('s2', 'UserPromptSubmit', { prompt: '계속' }), /play\.js memory/);
const anchor = ok('s2', ['memory']).match(/--save (t\d+)/)[1];
ok('s2', ['memory', '--save', anchor], '- 숲의 문이 열렸다');
ok('s2', ['memory', '--pin'], '도일은 왼손잡이');
assert.doesNotMatch(hook('s2', 'UserPromptSubmit', { prompt: '계속' }), /play\.js memory/);
out = ok('s2', ['brief']);
assert.match(out, /숲의 문이 열렸다/); assert.match(out, /왼손잡이/); assert.doesNotMatch(out, /결과1번/); assert.match(out, /결과13번/);

// 끝내기: 끝내자는 말은 이야기에 남지 않고, 이후 훅은 조용하다
log('s2', U('오늘은 여기까지')); ok('s2', ['end']);
assert.strictEqual(turns(id).pop(), 'a:결과13번');
assert.strictEqual(hook('s2', 'UserPromptSubmit', { prompt: '안녕' }), '');

assert.match(ok('s2', ['resume', id, '--say', '나 왔어']), /나 왔어[\s\S]*그 답을 지금 쓴다/);
assert.strictEqual(turns(id).pop(), 'u:나 왔어');

// 캐릭챗, 오프닝 없는 루트, 잘못된 입력
out = ok('s3', ['start', 'character', '--world', '숲', '--card', '늑대']);
assert.match(out, /늑대왕 설명문/); assert.match(turns(idOf(out))[0], /^a:.*플레이어, 나는 늑대왕/);
log('s3', U('<command-name>/doytale</command-name>'));
out = ok('s3', ['start', 'character', '--world', '숲', '--card', '늑대', '--say', '안녕']);
assert.match(out, /이미 말을 걸었다/); hook('s3', 'Stop', { last_assistant_message: '크르릉' });
assert.deepStrictEqual(turns(idOf(out)).slice(1), ['u:안녕', 'a:크르릉']);
out = ok('s4', ['start', 'story', '--world', '숲', '--route', 'r2']);
assert.match(out, /강에서 시작/); assert.deepStrictEqual(turns(idOf(out)), ['u:(이야기 시작)']);
assert.match(play('s5', ['start', 'story', '--world', '숲']).err, /루트/);
assert.match(play('s5', ['start', 'character', '--world', '숲', '--card', '없는이']).err, /없다/);
assert.strictEqual(play('s5', ['resume', '../../x']).code, 1);
for (let i = 0; i < 50; i += 1) { const n = Number(ok('x', ['roll', 'd6+2']).match(/→ (\d+)/)[1]); assert(n >= 3 && n <= 8); }

// 그림: 가짜 omniroute 로 앱의 조립·한도·초상 참조를 거쳐 저장하고 답변에 띄울 줄을 낸다. 키와 요청 문구는 기록에 남지 않는다
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
put('worlds/숲/assets/wolf.png', ''); fs.writeFileSync(`${T}/worlds/숲/assets/wolf.png`, Buffer.from(PNG, 'base64'));
const wolf = card('늑대왕', 'npc', false); wolf.data.extensions['doytale/slug'] = 'wolf'; put('worlds/숲/.doytale/cards/wolf.json', wolf);
const srv = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{require('fs').appendFileSync('${T}/req.txt',q.url+' '+b+'\\n');r.end(JSON.stringify({data:[{b64_json:'${PNG}'}]}))})}).listen(0,'127.0.0.1',function(){require('fs').writeFileSync('${T}/port',String(this.address().port))})`]);
srv.unref(); srv.stdout.destroy(); srv.stderr.destroy(); srv.stdin.destroy();
process.on('exit', () => srv.kill());
while (!fs.existsSync(`${T}/port`) || !fs.readFileSync(`${T}/port`, 'utf8')) spawnSync('sleep', ['0.05']);
put('home/.env', ''); fs.writeFileSync(`${T}/home/.env`, `OMNIROUTE_URL=http://127.0.0.1:${fs.readFileSync(`${T}/port`, 'utf8')}/v1\nOMNIROUTE_API_KEY=sk-test-secret\nDOYTALE_IMAGE_MODEL=codex/x-image\nDOYTALE_IMAGE_DAILY_LIMIT=2\n`, { mode: 0o600 });
fs.mkdirSync(`${T}/chat`);
log('s6', U('<command-name>/doytale</command-name>'));
const pic = idOf(ok('s6', ['start', 'character', '--world', '숲', '--card', '늑대']));
log('s6', U('그려줘'));
out = ok('s6', ['image'], '달빛 아래 늑대왕');
const line_ = out.match(/^::orca-visual\{file="(\S+\.html)" title="[^"]*"\}$/m);
assert(line_, out);
const html = fs.readFileSync(`${T}/chat/${line_[1]}`, 'utf8');
assert(fs.existsSync(`${T}/chat/${html.match(/src="([^"]+)"/)[1]}`));
const req = fs.readFileSync(`${T}/req.txt`, 'utf8');
assert.match(req, /^\/v1\/images\/edits/); assert.match(req, /world "숲"[\s\S]*늑대왕[\s\S]*Scene: 달빛 아래/); assert.match(req, /portrait\.png/);
log('s6', A('TOOL'), A(`여기 있어요.\n${line_[0]}`)); hook('s6', 'Stop', { last_assistant_message: `여기 있어요.\n${line_[0]}` });
assert.strictEqual(turns(pic).length, 1);
log('s6', U('문을 연다. 그 장면도 그려줘')); ok('s6', ['image', '--keep'], '문');
hook('s6', 'Stop', { last_assistant_message: `끼익.\n\n${line_[0]}` });
assert.deepStrictEqual(turns(pic).slice(1), ['u:문을 연다. 그 장면도 그려줘', 'a:끼익.']);
assert.match(play('s6', ['image'], '셋째').err, /모두 썼어요/);
log('s7', U('이어하자')); assert.match(ok('s7', ['resume', pic]), /달빛 아래 늑대왕/);
out = ok('s7', ['image', '--show', doc(pic).images[0].id]); // Orca 챗이 아니면 경로만
assert.doesNotMatch(out, /orca-visual/); assert(fs.existsSync(out.match(/그림 파일: (.+)/)[1]));
assert.strictEqual(fs.readFileSync(`${T}/req.txt`, 'utf8').match(/^\/v1/gm).length, 2);
assert.doesNotMatch(JSON.stringify(doc(pic)) + html + out, /sk-test-secret/);
console.log('ok');
