// 에이전트 임시공간 패널. 열 때와 새로고침 때만 조회한다(폴링 없음).
import {
  atom, Button, Callout, Heading, IconButton, ListItem, List, Row, Select, Spinner, Stack, Table, Text,
  plugin, read, set, type PanelContext
} from 'orca'
import type { DeleteData, ScanData } from './protocol'

const PAGE = 100
const CATS: [string, string][] = [['all', '전체(크기순)'], ['paste', '터미널 붙여넣기 이미지'], ['attach', 'Orca 채팅 첨부'], ['drops', 'Orca drops(끌어놓기)'], ['scratch', 'Claude 세션 scratchpad'], ['testres', '테스트 잔여물']]

type Confirm = { kind: 'clean'; count: number; bytes: number } | { kind: 'delete'; paths: string[]; bytes: number }

const scanData = atom<ScanData | null>(null)
const busy = atom<string | null>(null) // 하는 중인 일의 이름. 하나만 돈다.
const error = atom<string | null>(null)
const selected = atom<string[]>([])
const category = atom('all')
const offset = atom(0)
const confirm = atom<Confirm | null>(null)
const outcome = atom<{ what: string; r: DeleteData } | null>(null)

export function human(b: number): string {
  const u = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (b >= 1024 && i < 3) {
    b /= 1024
    i++
  }
  return i === 0 ? `${b}B` : `${b.toFixed(1)}${u[i]}`
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function refresh(): Promise<void> {
  set(busy, '조회 중')
  set(error, null)
  try {
    const d = await plugin.request('tmp.scan', { ...(read(category) === 'all' ? {} : { category: read(category) }), offset: read(offset) }, { timeoutMs: 100_000 })
    set(scanData, d)
    set(selected, [])
  } catch (e) {
    set(error, msg(e))
  } finally {
    set(busy, null)
  }
}

async function act(what: string, call: () => Promise<DeleteData>): Promise<void> {
  set(confirm, null)
  set(busy, what)
  set(error, null)
  try {
    set(outcome, { what, r: await call() })
  } catch (e) {
    set(error, msg(e))
  }
  set(busy, null)
  await refresh()
}

export function setup(_ctx: PanelContext): void {
  void refresh()
}

function page(by: number) {
  set(offset, Math.max(0, read(offset) + by))
  void refresh()
}

function askClean(d: ScanData) {
  const count = d.categories.reduce((n, c) => n + c.verdicts.safe.count, 0)
  set(confirm, { kind: 'clean', count, bytes: d.safe_bytes })
}

function askDelete(d: ScanData) {
  const keys = new Set(read(selected))
  const rows = d.items.filter((i) => keys.has(i.path))
  set(confirm, { kind: 'delete', paths: rows.map((i) => i.path), bytes: rows.reduce((n, i) => n + i.bytes, 0) })
}

function Summary({ d }: { d: ScanData }) {
  const v = (c: ScanData['categories'][number], k: 'safe' | 'ask' | 'keep') =>
    c.verdicts[k].count ? `${c.verdicts[k].count}개 · ${human(c.verdicts[k].bytes)}` : '-'
  return (
    <Table
      label="분류별 요약"
      selectionMode="none"
      columns={[
        { key: 'label', label: '분류' },
        { key: 'total', label: '전체', align: 'end' },
        { key: 'safe', label: '삭제 가능', align: 'end', hideBelow: 'sm' },
        { key: 'ask', label: '고르기', align: 'end' },
        { key: 'keep', label: '유지', align: 'end', hideBelow: 'md' }
      ]}
      rows={d.categories.map((c) => ({
        key: c.id,
        cells: { label: c.label, total: c.unavailable ? '확인 불가' : `${c.count}개 · ${human(c.bytes)}`, safe: v(c, 'safe'), ask: v(c, 'ask'), keep: v(c, 'keep') }
      }))}
    />
  )
}

/** 표 칸은 잘리므로, 마지막으로 고른 항목의 전체 경로·이유·파일 이름을 아래에 보인다. */
function Detail({ items, sel }: { items: ScanData['items']; sel: string[] }) {
  const i = items.find((x) => x.path === sel[sel.length - 1])
  if (!i) return null
  return (
    <Callout tone="neutral" title="고른 항목">
      <Stack gap="xs">
        <Text size="xs">{i.path}</Text>
        <Text size="xs" muted>{i.reason}</Text>
        {i.names && i.names.length > 0 && <Text size="xs">{`파일: ${i.names.join(', ')}`}</Text>}
      </Stack>
    </Callout>
  )
}

function Outcome() {
  const o = read(outcome)
  if (!o) return null
  const { r } = o
  return (
    <Stack gap="xs">
      <Callout tone={r.refused_count && !r.deleted_count ? 'danger' : 'success'} title={`${o.what} 완료`}>
        <Text>{`${r.deleted_count}건 삭제, ${human(r.freed_bytes)} 확보${r.refused_count ? ` · ${r.refused_count}건 거부` : ''}`}</Text>
      </Callout>
      {r.refused_count > 0 && (
        <Callout tone="warning" title="CLI가 거부한 항목">
          <List label="거부된 항목">
            {r.refused.map((x) => (
              <ListItem key={x.path} title={x.path} description={x.reason} />
            ))}
          </List>
          {r.refused_count > r.refused.length && <Text muted size="xs">{`… 외 ${r.refused_count - r.refused.length}건`}</Text>}
        </Callout>
      )}
    </Stack>
  )
}

function Confirmation() {
  const c = read(confirm)
  if (!c) return null
  const n = c.kind === 'clean' ? c.count : c.paths.length
  const what = c.kind === 'clean' ? '바로 지울 수 있는 것 정리' : '고른 항목 삭제'
  return (
    <Callout tone="warning" title="삭제 확인" icon="warning">
      <Stack gap="sm">
        <Text>{`${n}개, ${human(c.bytes)}를 지웁니다. 되돌릴 수 없습니다.`}</Text>
        <Row gap="xs">
          <Button
            tone="danger"
            onPress={() =>
              act(what, () => (c.kind === 'clean' ? plugin.request('tmp.clean', undefined, { timeoutMs: 100_000 }) : plugin.request('tmp.delete', { paths: c.paths }, { timeoutMs: 120_000 })))
            }
          >
            삭제
          </Button>
          <Button variant="ghost" onPress={() => set(confirm, null)}>취소</Button>
        </Row>
      </Stack>
    </Callout>
  )
}

export default function Panel() {
  const d = read(scanData)
  const b = read(busy)
  const err = read(error)
  const sel = read(selected)
  const items = d ? d.items : []
  const selBytes = items.filter((i) => sel.includes(i.path)).reduce((n, i) => n + i.bytes, 0)
  const safeCount = d ? d.categories.reduce((n, c) => n + c.verdicts.safe.count, 0) : 0
  const total = d ? d.categories.reduce((n, c) => n + c.bytes, 0) : 0
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>{`임시공간${d ? ` · ${human(total)}` : ''}`}</Heading>
        <Row gap="xs" align="center">
          {b && <Spinner label={b} />}
          <IconButton icon="refresh" label="새로고침" tooltip="새로고침" disabled={!!b} onPress={refresh} />
        </Row>
      </Row>
      {err && <Callout tone="danger" title="실패" icon="error"><Text>{err}</Text></Callout>}
      {d && (
        <Stack gap="md">
          {d.categories.filter((c) => c.unavailable).map((c) => (
            <Callout key={c.id} tone="warning" title={`${c.label}: 확인 불가`} icon="warning">
              <Text>{c.unavailable ?? ''}</Text>
            </Callout>
          ))}
          <Summary d={d} />
          <Row gap="sm" align="center" wrap>
            <Button
              tone="accent"
              icon="delete"
              disabled={!!b || safeCount === 0}
              onPress={() => askClean(d)}
            >
              {`바로 지울 수 있는 것 정리 (${safeCount}개 · ${human(d.safe_bytes)})`}
            </Button>
          </Row>
          <Confirmation />
          <Outcome />
          <Row justify="between" align="center" wrap>
            <Text weight="semibold">{read(category) === 'all' ? '정리 후보 (safe · ask, 크기순)' : '분류 전체 (keep은 선택 불가)'}</Text>
            <Button
              tone="danger"
              variant="outline"
              icon="delete"
              disabled={!!b || sel.length === 0}
              onPress={() => askDelete(d)}
            >
              {`고른 항목 삭제 (${sel.length}개${sel.length ? ` · ${human(selBytes)}` : ''})`}
            </Button>
          </Row>
          <Row gap="sm" align="end" wrap>
            <Select
              label="분류"
              value={read(category)}
              options={CATS.map(([value, label]) => ({ value, label }))}
              onChange={(v) => {
                set(category, v)
                set(offset, 0)
                void refresh()
              }}
            />
            {d.total > PAGE && (
              <Row gap="xs" align="center">
                <Button size="sm" variant="outline" disabled={!!b || d.offset === 0} onPress={() => page(-PAGE)}>이전</Button>
                <Text size="xs" muted>{`${d.offset + 1}–${d.offset + items.length} / ${d.total}`}</Text>
                <Button size="sm" variant="outline" disabled={!!b || d.omitted.count === 0} onPress={() => page(PAGE)}>다음</Button>
              </Row>
            )}
          </Row>
          <Table
            label="정리 후보"
            selectionMode="multiple"
            selected={sel}
            onSelectionChange={(s) => set(selected, s.keys)}
            maxHeight="lg"
            emptyText="정리할 항목이 없습니다."
            columns={[
              { key: 'size', label: '크기', align: 'end', width: 'xs' },
              { key: 'last', label: '마지막 사용', width: 'sm' },
              { key: 'verdict', label: '판정', width: 'xs' },
              { key: 'reason', label: '이유', width: 'lg' },
              { key: 'names', label: '파일', minWidth: 'md' },
              { key: 'path', label: '경로', minWidth: 'md' }
            ]}
            rows={items.map((i) => ({
              key: i.path,
              disabled: i.verdict === 'keep', // 고를 수 없다(CLI도 거부한다)
              cells: { size: human(i.bytes), last: i.last_used.slice(0, 10), verdict: i.verdict, path: i.path, names: (i.names ?? []).join(', '), reason: i.reason }
            }))}
          />
          <Detail items={items} sel={sel} />
          {d.omitted.count > 0 && (
            <Text muted size="xs">{`${d.offset + items.length}번째까지 표시했습니다. 나머지 ${d.omitted.count}개(${human(d.omitted.bytes)})는 더 작은 항목입니다.`}</Text>
          )}
        </Stack>
      )}
      {!d && !err && <Text muted>조회 중…</Text>}
    </Stack>
  )
}
