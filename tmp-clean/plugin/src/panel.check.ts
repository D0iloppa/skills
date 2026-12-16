import { defineCheck } from 'orca/testing'
import { SCAN } from './fixtures'

export default defineCheck({
  loaded: { requests: { 'tmp.scan': () => SCAN } },
  empty: { requests: { 'tmp.scan': () => ({ ...SCAN, safe_bytes: 0, omitted: { count: 0, bytes: 0 }, items: [], categories: SCAN.categories.map((c) => ({ ...c, verdicts: { ...c.verdicts, safe: { count: 0, bytes: 0 } } })) }) } }
})
