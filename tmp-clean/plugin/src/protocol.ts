// 패널 <-> worker 계약. 두 쪽이 모두 읽는다.
export {}

export const CATEGORIES = ['paste', 'attach', 'drops', 'scratch', 'testres'] as const
export type Verdict = 'safe' | 'ask' | 'keep'
export type Cat = {
  id: string
  label: string
  count: number
  bytes: number
  verdicts: Record<Verdict, { count: number; bytes: number }>
  ask_children: { count: number; bytes: number }
  /** 조회할 수 없을 때의 이유(예: DAS 링크 끊김). 0개와 다르다. */
  unavailable?: string
}
export type Item = {
  path: string
  category: string
  bytes: number
  last_used: string
  verdict: Verdict
  reason: string
  /** 채팅 첨부: 업로드 폴더 안의 파일 이름(최대 5개) */
  names?: string[]
}
export type ScanData = {
  safe_bytes: number
  categories: Cat[]
  omitted: { count: number; bytes: number }
  /** 고른 분류(또는 전체) 안의 항목 수와, 이 쪽이 시작하는 위치 */
  total: number
  offset: number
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
    'tmp.scan': { input?: { category?: string; offset?: number }; output: ScanData }
    'tmp.clean': { output: DeleteData }
    'tmp.delete': { input: { paths: string[] }; output: DeleteData }
  }
}
