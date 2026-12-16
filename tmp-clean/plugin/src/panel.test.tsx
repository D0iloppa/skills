import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import { SCAN } from './fixtures'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const DONE = { deleted_count: 1, freed_bytes: 20_000_000, refused_count: 1, refused: [{ path: '/fake/x', reason: 'keep: 실행 중이거나 열려 있음' }] }

test('열면 조회하고, 고른 항목은 확인을 거쳐 지운다', async () => {
  const calls: unknown[] = []
  const host = mockHost({
    requests: {
      'tmp.scan': () => SCAN,
      'tmp.delete': (input: unknown) => {
        calls.push(input)
        return DONE
      }
    }
  })
  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ text: /Orca drops/ }))
  assert.ok(panel.find({ text: /내용이 같은 파일/ }))
  assert.ok(panel.find({ text: /사용 중인 세션의 오래된 파일/ }))
  await panel.selectRows({ label: '정리 후보' }, [SCAN.items[1].path])
  await panel.press({ text: /고른 항목 삭제/ })
  assert.ok(panel.find({ text: SCAN.items[1].path }), '고른 항목의 전체 경로가 아래에 보인다')
  assert.deepEqual(calls, [], '확인 전에는 지우지 않는다')
  assert.ok(panel.find({ text: /1개, 19\.1MB를 지웁니다/ }))
  await panel.press({ text: '삭제' })
  assert.deepEqual(calls, [{ paths: [SCAN.items[1].path] }])
  assert.ok(panel.find({ text: /1건 삭제, 19\.1MB 확보 · 1건 거부/ }))
  assert.ok(panel.find({ text: /keep: 실행 중이거나 열려 있음/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('safe 정리는 확인 뒤 clean 을 부른다', async () => {
  let cleaned = 0
  const host = mockHost({ requests: { 'tmp.scan': () => SCAN, 'tmp.clean': () => (cleaned++, DONE) } })
  panel = await mount(panelModule, { host })
  await panel.press({ text: /바로 지울 수 있는 것 정리/ })
  assert.equal(cleaned, 0)
  assert.ok(panel.find({ text: /2개, 2\.9MB를 지웁니다/ }))
  await panel.press({ text: '취소' })
  assert.equal(cleaned, 0)
  await panel.press({ text: /바로 지울 수 있는 것 정리/ })
  await panel.press({ text: '삭제' })
  assert.equal(cleaned, 1)
})

test('조회 실패를 보여 준다', async () => {
  const host = mockHost({ requests: { 'tmp.scan': () => { throw new Error('워크스페이스 /DEVELOP 를 찾지 못했습니다') } } })
  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ text: /\/DEVELOP 를 찾지 못했습니다/ }))
})

const PASTE = {
  ...SCAN,
  total: 250,
  omitted: { count: 150, bytes: 1 },
  items: [
    { ...SCAN.items[0], path: '/fake/tmp/orca-paste-new.png', category: 'paste', verdict: 'keep' as const, reason: '최근 24시간 안에 바뀜' },
    { ...SCAN.items[2], path: '/fake/tmp/orca-paste-old.png', category: 'paste' }
  ]
}

test('분류를 고르면 그 분류만 다시 조회하고, keep 은 고를 수 없으며, 다음 쪽을 본다', async () => {
  const inputs: unknown[] = []
  const host = mockHost({ requests: { 'tmp.scan': (i: unknown) => (inputs.push(i), i && (i as { category?: string }).category ? PASTE : SCAN) } })
  panel = await mount(panelModule, { host })
  await panel.select({ label: '분류' }, 'paste')
  assert.deepEqual(inputs[0], { offset: 0 })
  assert.deepEqual(inputs[1], { category: 'paste', offset: 0 })
  assert.ok(panel.find({ text: /최근 24시간 안에 바뀜/ }))
  await assert.rejects(async () => panel!.selectRows({ label: '정리 후보' }, ['/fake/tmp/orca-paste-new.png']), /no enabled row/)
  await panel.selectRows({ label: '정리 후보' }, ['/fake/tmp/orca-paste-old.png'])
  assert.ok(panel.find({ text: /고른 항목 삭제 \(1개/ }))
  await panel.press({ text: '다음' })
  assert.deepEqual(inputs[2], { category: 'paste', offset: 100 })
  assert.deepEqual(panel.errors, [])
})

test('조회할 수 없는 분류는 0개가 아니라 확인 불가와 이유를 보인다', async () => {
  const bad = { ...SCAN, categories: SCAN.categories.map((c) => (c.id === 'drops' ? { ...c, count: 0, bytes: 0, unavailable: 'drops 링크 대상이 없음 — DAS 연결을 확인하세요' } : c)) }
  const host = mockHost({ requests: { 'tmp.scan': () => bad } })
  panel = await mount(panelModule, { host })
  const tree = JSON.stringify(panel.tree())
  assert.ok(tree.includes('Orca drops(끌어놓기): 확인 불가'), '경고 제목')
  assert.ok(tree.includes('DAS 연결을 확인하세요'), '이유')
  assert.ok(tree.includes('"total":"확인 불가"'), '요약 표 칸')
  assert.deepEqual(panel.errors, [])
})
