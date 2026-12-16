// 시험·check 용 가짜 CLI 출력. 실제 임시공간이 아니다.
import type { ScanData } from './protocol'

const cat = (id: string, label: string, safe: number, ask: number, keep: number) => ({
  id,
  label,
  count: safe + ask + keep,
  bytes: (safe + ask + keep) * 1000,
  verdicts: { safe: { count: safe, bytes: safe * 1000 }, ask: { count: ask, bytes: ask * 1000 }, keep: { count: keep, bytes: keep * 1000 } },
  ask_children: { count: 0, bytes: 0 }
})

export const SCAN: ScanData = {
  safe_bytes: 3_000_000,
  categories: [cat('drops', 'Orca drops(끌어놓기)', 0, 2, 0), cat('scratch', 'Claude 세션 scratchpad', 2, 1, 1), cat('testres', '테스트 잔여물', 0, 0, 40)],
  omitted: { count: 7, bytes: 12_345 },
  total: 10,
  offset: 0,
  items: [
    { path: '/fake/home/.orca/drops/a.tar.gz', category: 'drops', bytes: 90_000_000, last_used: '2026-11-01T10:00:00', verdict: 'ask', reason: '원본이 여기뿐일 수 있음(항상 사람이 결정) · 내용이 같은 파일: a copy.tar.gz' },
    { path: '/fake/tmp/claude-1000/p/live/scratchpad/big.bin', category: 'scratch', bytes: 20_000_000, last_used: '2026-12-01T10:00:00', verdict: 'ask', reason: '사용 중인 세션의 오래된 파일(14일 안 바뀜)' },
    { path: '/fake/tmp/claude-1000/p/old1', category: 'scratch', bytes: 2_000_000, last_used: '2026-10-01T10:00:00', verdict: 'safe', reason: '75일 넘게 안 쓰임' },
    { path: '/fake/home/.orca/agent-session-attachments/3f2a-upload', category: 'attach', bytes: 1_000_000, last_used: '2026-12-15T10:00:00', verdict: 'keep', reason: '최근 24시간 안에 바뀜', names: ['스크린샷 1.png', '보고서 & 100%.pdf'] }
  ]
}
