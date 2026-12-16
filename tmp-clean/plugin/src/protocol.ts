// 패널 <-> worker 계약. 두 쪽이 모두 읽는다.
export {}

export type Verdict = 'safe' | 'ask' | 'keep'
export type Cat = {
  id: string
  label: string
  count: number
  bytes: number
  verdicts: Record<Verdict, { count: number; bytes: number }>
  ask_children: { count: number; bytes: number }
}
export type Item = {
  path: string
  category: string
  bytes: number
  last_used: string
  verdict: Verdict
  reason: string
}
export type ScanData = {
  safe_bytes: number
  categories: Cat[]
  omitted: { count: number; bytes: number }
  items: Item[]
}
export type DeleteData = {
  deleted_count: number
  freed_bytes: number
  refused_count: number
  refused: { path: string; reason: string }[]
}

declare module 'orca' {
  interface PluginRequests {
    'tmp.scan': { output: ScanData }
    'tmp.clean': { output: DeleteData }
    'tmp.delete': { input: { paths: string[] }; output: DeleteData }
  }
}
