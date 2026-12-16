import { defineCheck } from 'orca/testing'
import { SCAN } from './fixtures'

const keep = { ...SCAN.items[0], path: '/fake/tmp/orca-paste-new.png', category: 'paste', verdict: 'keep' as const, reason: '최근 24시간 안에 바뀜' }

export default defineCheck({
  drops_unavailable: { requests: { 'tmp.scan': () => ({ ...SCAN, categories: SCAN.categories.map((c) => (c.id === 'drops' ? { ...c, count: 0, bytes: 0, unavailable: 'drops 링크 대상이 없음 — DAS 연결을 확인하세요' } : c)) }) } },
  paste_page2: { requests: { 'tmp.scan': () => ({ ...SCAN, total: 250, offset: 100, items: [keep, ...SCAN.items] }) } },
  loaded: { requests: { 'tmp.scan': () => SCAN } },
  empty: { requests: { 'tmp.scan': () => ({ ...SCAN, safe_bytes: 0, omitted: { count: 0, bytes: 0 }, items: [], categories: SCAN.categories.map((c) => ({ ...c, verdicts: { ...c.verdicts, safe: { count: 0, bytes: 0 } } })) }) } }
})
