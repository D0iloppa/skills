import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { SCAN } from './fixtures'

// 터미널을 흉내 낸다: 입력된 명령에서 마커와 인자를 읽어 CLI가 냈을 줄을 돌려준다.
function fakeTerminal(answer: (cmd: string) => string[]) {
  const cmds: string[] = []
  let last = ''
  const host = mockHost({
    settings: { cliPath: '~/x/tmp_clean.py', workspacePath: '/DEVELOP', fakeRoot: '/fake' },
    results: {
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'd', path: '/DEVELOP', branch: null, hostId: 'local' }], truncated: false },
      'terminal.create': (p: { command: string }) => {
        cmds.push(p.command)
        last = p.command
        return { terminalId: 't1' }
      },
      'terminal.read': () => {
        const tag = /B-(\w+)/.exec(last)![1]
        // 되돌려 보인 명령줄에는 마커가 쪼개져 있어 찾는 줄과 섞이지 않는다.
        return { lines: [last, `@@TCB-${tag}`, ...answer(last), `@@TCE-${tag}`, '$ '], truncated: false }
      },
      'terminal.close': {}
    }
  })
  return { host, cmds }
}

const scanLines = [JSON.stringify({ safe_bytes: SCAN.safe_bytes, categories: SCAN.categories, omitted: SCAN.omitted, items: 3 }), ...SCAN.items.map((i) => JSON.stringify(i))]

test('scan: 줄 단위 출력을 읽고 터미널을 닫는다', async () => {
  const { host, cmds } = fakeTerminal(() => scanLines)
  const worker = await mountWorker(main, { host })
  const r = (await worker.request('tmp.scan')) as typeof SCAN
  assert.equal(r.items.length, 3)
  assert.equal(r.omitted.count, 7)
  assert.match(cmds[0], /TMP_CLEAN_BASE='\/fake' python3 "\$HOME"'\/x\/tmp_clean.py' scan --json --top 100/)
  assert.equal(host.callsOf('terminal.close').length, 1)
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

test('워크스페이스가 없으면 안내한다', async () => {
  const host = mockHost({ settings: { cliPath: 'x', workspacePath: '/nope' }, results: { 'workspace.list': { workspaces: [], truncated: false } } })
  const worker = await mountWorker(main, { host })
  await assert.rejects(() => worker.request('tmp.scan'), /\/nope/)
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
