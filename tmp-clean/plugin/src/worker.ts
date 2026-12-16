// 서버의 tmp_clean.py 를 Orca가 이미 맺은 연결(host API terminal.create/read)로 실행한다.
// 새 포트·키·웹서버 없음. 출력은 마커 사이의 줄만 읽는다.
import type { OrcaWorkerApi } from 'orca/worker'
import { CATEGORIES, type DeleteData, type ScanData } from './protocol'

const TOP = 100 // 터미널 읽기 한도(약 40KB)에 맞춘 표시 개수
const BATCH_CHARS = 3000 // 한 번에 타이핑할 명령 길이 상한
const TIMEOUT_MS = 90_000

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const fail = (message: string) => Object.assign(new Error(message), { code: 'tmp_clean_failed' })

type Cfg = { cli: string; workspacePath: string; fakeRoot: string }

async function config(orca: OrcaWorkerApi): Promise<Cfg> {
  const s = await orca.settings.get()
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string).trim() : '')
  const cfg = { cli: str('cliPath'), workspacePath: str('workspacePath'), fakeRoot: str('fakeRoot') }
  for (const v of Object.values(cfg)) if (/[\u0000-\u001f]/.test(v)) throw fail('설정에 제어 문자가 있습니다.')
  if (!cfg.cli) throw fail('설정에 tmp_clean.py 경로가 없습니다.')
  return cfg
}

async function workspaceId(orca: OrcaWorkerApi, path: string): Promise<string> {
  const { workspaces } = await orca.host.call('workspace.list')
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
  const w = workspaces.find((x) => norm(x.path) === norm(path))
  if (!w) throw fail(`워크스페이스 ${path} 를 Orca에서 찾지 못했습니다. 설정의 워크스페이스 경로를 확인하세요.`)
  return w.id
}

function shellLine(cfg: Cfg, tag: string, args: string[]): string {
  const cli = cfg.cli.startsWith('~/') ? `"$HOME"${q(cfg.cli.slice(1))}` : q(cfg.cli)
  const env = cfg.fakeRoot ? `TMP_CLEAN_BASE=${q(cfg.fakeRoot)} ` : ''
  // 마커는 printf 인자로 쪼개 써서, 터미널이 되돌려 보여 주는 명령줄과 섞이지 않는다.
  const body = `${env}python3 ${cli} ${args.join(' ')}`
  return `printf '@@TC%s\\n' B-${tag}; ${body}; printf '\\n@@TC%s\\n' E-${tag}`
}

/** 명령을 새 터미널에서 돌리고 마커 사이 줄을 돌려준다. 끝나면 터미널을 닫는다. */
async function run(orca: OrcaWorkerApi, cfg: Cfg, args: string[]): Promise<string[]> {
  const workspace = await workspaceId(orca, cfg.workspacePath)
  const tag = Math.random().toString(36).slice(2, 10)
  const { terminalId } = await orca.host.call('terminal.create', {
    workspaceId: workspace,
    title: 'tmp-clean',
    command: shellLine(cfg, tag, args)
  })
  try {
    const t0 = Date.now()
    while (Date.now() - t0 < TIMEOUT_MS) {
      await sleep(400)
      const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: 2000 })
      const b = lines.findIndex((l) => l.includes(`@@TCB-${tag}`))
      const e = lines.findIndex((l) => l.includes(`@@TCE-${tag}`))
      if (b >= 0 && e > b) return lines.slice(b + 1, e)
    }
    throw fail('CLI 응답이 90초 안에 오지 않았습니다.')
  } finally {
    await orca.host.call('terminal.close', { terminalId }).catch(() => undefined)
  }
}

function json<T>(text: string): T {
  try {
    return JSON.parse(text) as T
  } catch {
    throw fail(`CLI 출력을 읽지 못했습니다: ${text.slice(0, 300)}`)
  }
}

/** 분류는 허용 목록으로, 오프셋은 정수로만 받아 셸에 넣는다. */
export function scanArgs(category?: string, offset?: number): string[] {
  const a = ['scan', '--json', '--top', String(TOP)]
  if (category) {
    if (!(CATEGORIES as readonly string[]).includes(category)) throw fail('알 수 없는 분류입니다.')
    a.push('--category', category)
  }
  if (offset) {
    if (!Number.isInteger(offset) || offset < 0) throw fail('오프셋이 올바르지 않습니다.')
    a.push('--offset', String(offset))
  }
  return a
}

export function parseScan(lines: string[]): ScanData {
  const rows = lines.map((l) => l.trim()).filter((l) => l.startsWith('{'))
  if (!rows.length) throw fail(`CLI 출력이 비었습니다: ${lines.join(' ').slice(0, 300)}`)
  const head = json<Omit<ScanData, 'items'>>(rows[0])
  return { ...head, items: rows.slice(1).map((r) => json<ScanData['items'][number]>(r)) }
}

export function parseDelete(lines: string[]): DeleteData {
  const row = lines.map((l) => l.trim()).find((l) => l.startsWith('{'))
  if (!row) throw fail(`CLI 출력이 비었습니다: ${lines.join(' ').slice(0, 300)}`)
  return json<DeleteData>(row)
}

export function batches(paths: string[]): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  let len = 0
  for (const p of paths) {
    const a = q(p)
    if (cur.length && len + a.length > BATCH_CHARS) {
      out.push(cur)
      cur = []
      len = 0
    }
    cur.push(p)
    len += a.length + 1
  }
  if (cur.length) out.push(cur)
  return out
}

export default function activate(orca: OrcaWorkerApi): void {
  let busy = false
  // 한 번에 하나만: 동시에 두 번 지우거나 조회하지 않는다.
  const exclusive = async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (busy) throw fail('이미 실행 중입니다. 끝난 뒤 다시 누르세요.')
    busy = true
    try {
      return await fn()
    } finally {
      busy = false
    }
  }

  orca.panels.handle('tmp.scan', (input) =>
    exclusive(async () => {
      const cfg = await config(orca)
      return parseScan(await run(orca, cfg, scanArgs(input?.category, input?.offset)))
    })
  )

  orca.panels.handle('tmp.clean', () =>
    exclusive(async () => {
      const cfg = await config(orca)
      return parseDelete(await run(orca, cfg, ['clean', '--json', '--brief']))
    })
  )

  orca.panels.handle('tmp.delete', ({ paths }) =>
    exclusive(async () => {
      if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || /[\u0000-\u001f]/.test(p)))
        throw fail('지울 경로가 올바르지 않습니다.')
      const cfg = await config(orca)
      const total: DeleteData = { deleted_count: 0, freed_bytes: 0, refused_count: 0, refused: [] }
      for (const batch of batches(paths)) {
        const r = parseDelete(await run(orca, cfg, ['delete', '--json', '--brief', ...batch.map(q)]))
        total.deleted_count += r.deleted_count
        total.freed_bytes += r.freed_bytes
        total.refused_count += r.refused_count
        total.refused.push(...r.refused)
      }
      return total
    })
  )
}
