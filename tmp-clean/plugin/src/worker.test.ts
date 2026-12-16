import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { _setOrcaCli } from './worker'
import { SCAN } from './fixtures'

// 메인 PC의 orca CLI를 흉내 낸다: 입력된 명령에서 마커를 읽어 CLI가 냈을 줄을 돌려준다.
function fakeTerminal(answer: (cmd: string) => string[]) {
  const cmds: string[] = []
  const calls: string[][] = []
  let last = ''
  _setOrcaCli(async (args) => {
    calls.push(args)
    const ok = (result: unknown) => JSON.stringify({ ok: true, result })
    if (args[1] === 'create') {
      last = args[args.indexOf('--command') + 1]
      cmds.push(last)
      return ok({ terminal: { handle: 'term_1' } })
    }
    if (args[1] === 'read') {
      const tag = /B-(\w+)/.exec(last)![1]
      // 되돌려 보인 명령줄에는 마커가 쪼개져 있어 찾는 줄과 섞이지 않는다.
      return ok({ terminal: { tail: [last, `@@TCB-${tag}`, ...answer(last), `@@TCE-${tag}`, '$ '] } })
    }
    return ok({ close: {} })
  })
  const host = mockHost({ settings: { cliPath: '~/x/tmp_clean.py', workspacePath: '/DEVELOP', environment: 'doil-wsl', fakeRoot: '/fake' } })
  return { host, cmds, calls }
}

const scanLines = [JSON.stringify({ safe_bytes: SCAN.safe_bytes, categories: SCAN.categories, omitted: SCAN.omitted, items: 3 }), ...SCAN.items.map((i) => JSON.stringify(i))]

test('scan: 줄 단위 출력을 읽고 터미널을 닫는다', async () => {
  const { host, cmds, calls } = fakeTerminal(() => scanLines)
  const worker = await mountWorker(main, { host })
  const r = (await worker.request('tmp.scan')) as typeof SCAN
  assert.deepEqual(calls[0].slice(0, 4), ['terminal', 'create', '--worktree', 'path:/DEVELOP'])
  assert.deepEqual(calls[0].slice(-3), ['--environment', 'doil-wsl', '--json'])
  assert.equal(r.items.length, 4)
  assert.equal(r.omitted.count, 7)
  assert.match(cmds[0], /TMP_CLEAN_BASE='\/fake' python3 "\$HOME"'\/x\/tmp_clean.py' scan --json --top 100/)
  assert.equal(calls.filter((c) => c[1] === 'close').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('delete: 경로를 따옴표로 감싸 보내고 거부 사유를 합친다', async () => {
  const { host, cmds } = fakeTerminal((c) => [
    JSON.stringify({ dry_run: false, deleted_count: c.includes('it'+"'\\''"+'s') ? 0 : 1, freed_bytes: 10, refused_count: 1, refused: [{ path: '/p', reason: 'keep: 실행 중이거나 열려 있음' }] })
  ])
  const worker = await mountWorker(main, { host })
  const r = (await worker.request('tmp.delete', { paths: ["/fake/it's", '/fake/b'] })) as { deleted_count: number; refused: unknown[] }
  assert.equal(r.refused.length, 1)
  assert.match(cmds[0], /delete --json --brief '\/fake\/it'\\''s' '\/fake\/b'/)
  await worker.deactivate()
})

test('delete: 긴 목록은 여러 번에 나눠 보낸다', () => {
  const paths = Array.from({ length: 200 }, (_, i) => `/fake/tmp/claude-1000/project/session-${i}`)
  const b = main.batches(paths)
  assert.ok(b.length > 1)
  assert.deepEqual(b.flat(), paths)
})

test('clean: CLI가 JSON이 아닌 것을 내면 오류로 알린다', async () => {
  const { host } = fakeTerminal(() => ['Traceback (most recent call last):'])
  const worker = await mountWorker(main, { host })
  await assert.rejects(() => worker.request('tmp.clean'), /CLI 출력/)
  await worker.deactivate()
})

test('설정이 이상하면 CLI를 부르기 전에 거부한다', async () => {
  const { calls } = fakeTerminal(() => [])
  const host = mockHost({ settings: { cliPath: 'x', workspacePath: '/DEVELOP', environment: 'a b; calc' } })
  const worker = await mountWorker(main, { host })
  await assert.rejects(() => worker.request('tmp.scan'), /환경 이름/)
  assert.equal(calls.length, 0)
  await worker.deactivate()
})

test('scan: 분류·오프셋은 허용된 값만 명령에 들어간다', async () => {
  assert.deepEqual(main.scanArgs('paste', 100), ['scan', '--json', '--top', '100', '--category', 'paste', '--offset', '100'])
  assert.throws(() => main.scanArgs("paste; rm -rf ~"), /분류/)
  assert.throws(() => main.scanArgs('paste', -1), /오프셋/)
  assert.throws(() => main.scanArgs('paste', 1.5), /오프셋/)
  const { host, cmds } = fakeTerminal(() => scanLines)
  const worker = await mountWorker(main, { host })
  await worker.request('tmp.scan', { category: 'attach', offset: 100 })
  assert.match(cmds[0], /scan --json --top 100 --category attach --offset 100/)
  await worker.deactivate()
})

test('delete: 한글·공백·&·%·작은따옴표 파일명은 인자와 셸 줄에 그대로 간다', async () => {
  const { host, cmds, calls } = fakeTerminal(() => [JSON.stringify({ dry_run: false, deleted_count: 1, freed_bytes: 1, refused_count: 0, refused: [] })])
  const worker = await mountWorker(main, { host })
  const p = "/fake/보고서 & 100%'s (최종).pdf"
  await worker.request('tmp.delete', { paths: [p] })
  assert.match(cmds[0], /delete --json --brief '\/fake\/보고서 & 100%'\\''s \(최종\)\.pdf'/)
  assert.equal(calls[0][calls[0].indexOf('--command') + 1], cmds[0]) // 한 인자로 통째로, cmd.exe 를 거치지 않는다
  await worker.deactivate()
})

test('동시에 두 번 불러도 차례로 돈다', async () => {
  let running = 0
  let peak = 0
  let last = ''
  const worker = await mountWorker(main, { host: mockHost({ settings: { cliPath: 'x', workspacePath: '/DEVELOP', environment: 'doil-wsl' } }) })
  _setOrcaCli(async (args) => {
    const ok = (result: unknown) => JSON.stringify({ ok: true, result })
    if (args[1] === 'create') {
      running++
      peak = Math.max(peak, running)
      last = args[args.indexOf('--command') + 1]
      return ok({ terminal: { handle: 'h' } })
    }
    if (args[1] === 'read') {
      const tag = /B-(\w+)/.exec(last)![1]
      return ok({ terminal: { tail: [`@@TCB-${tag}`, ...scanLines, `@@TCE-${tag}`] } })
    }
    running--
    return ok({})
  })
  const [a, b] = await Promise.all([worker.request('tmp.scan'), worker.request('tmp.scan')])
  assert.ok(a && b)
  assert.equal(peak, 1)
  await worker.deactivate()
})
