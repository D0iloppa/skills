// 서버의 tmp_clean.py 를 Orca가 이미 맺은 연결로 실행한다: 메인 PC의 `orca terminal create/read/close --environment <서버>`.
// (host API workspace.list 는 메인 PC 자신의 워크스페이스만 줘서 원격 서버를 잡지 못한다.) 새 포트·키·웹서버 없음. 출력은 마커 사이의 줄만 읽는다.
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { CATEGORIES, type DeleteData, type ScanData } from './protocol'

const TOP = 100 // 터미널 읽기 한도(약 40KB)에 맞춘 표시 개수
const BATCH_CHARS = 3000 // 한 번에 타이핑할 명령 길이 상한
const TIMEOUT_MS = 90_000

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const fail = (message: string) => Object.assign(new Error(message), { code: 'tmp_clean_failed' })

type Cfg = { cli: string; workspacePath: string; environment: string; fakeRoot: string }

async function config(orca: OrcaWorkerApi): Promise<Cfg> {
  const s = await orca.settings.get()
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string).trim() : '')
  const cfg = { cli: str('cliPath'), workspacePath: str('workspacePath'), environment: str('environment'), fakeRoot: str('fakeRoot') }
  for (const v of Object.values(cfg)) if (/[\u0000-\u001f]/.test(v)) throw fail('설정에 제어 문자가 있습니다.')
  if (!cfg.cli) throw fail('설정에 tmp_clean.py 경로가 없습니다.')
  if (!cfg.environment || !/^[\w.:@-]+$/.test(cfg.environment)) throw fail('설정의 Orca 환경 이름이 올바르지 않습니다.')
  if (!cfg.workspacePath) throw fail('설정에 워크스페이스 경로가 없습니다.')
  return cfg
}

/** 메인 PC의 orca CLI. 셸을 거치지 않고(execFile) 인자를 그대로 넘기므로 cmd.exe 따옴표 문제가 없다. */
function orcaExe(): string[] {
  // 워커는 Orca 앱 실행 파일로 돈다(process.execPath). 설치 폴더의 resources/bin/orca.exe 가 CLI다.
  const local = process.env.LOCALAPPDATA
  return [
    join(dirname(process.execPath), 'resources', 'bin', 'orca.exe'),
    ...(local ? [join(local, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')] : []),
    'orca.exe'
  ]
}

function execOrca(args: string[]): Promise<string> {
  const tryExe = (i: number): Promise<string> =>
    new Promise((resolve, reject) => {
      const exes = orcaExe()
      // 워커 환경의 ELECTRON_RUN_AS_NODE 는 CLI가 앱을 node 로 띄우게 하므로 넘기지 않는다.
      const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env
      execFile(exes[i], args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 1 << 26, windowsHide: true, env }, (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT' && i + 1 < exes.length) return resolve(tryExe(i + 1))
        if (err && !stdout) return reject(fail(`orca CLI 실패: ${String(stderr || err.message).slice(0, 300)}`))
        resolve(stdout)
      })
    })
  return tryExe(0)
}

// 시험에서 바꿔 끼운다.
let orcaCli: (args: string[]) => Promise<string> = execOrca
export function _setOrcaCli(f: typeof orcaCli): void {
  orcaCli = f
}

async function orcaJson(cfg: Cfg, args: string[]): Promise<any> {
  const out = await orcaCli([...args, '--environment', cfg.environment, '--json'])
  let j: any
  try {
    j = JSON.parse(out)
  } catch {
    throw fail(`orca CLI 출력을 읽지 못했습니다: ${out.slice(0, 300)}`)
  }
  if (!j.ok) throw fail(`orca CLI 오류: ${j.error?.message ?? out.slice(0, 300)}`)
  return j.result
}

function shellLine(cfg: Cfg, tag: string, args: string[]): string {
  const cli = cfg.cli.startsWith('~/') ? `"$HOME"${q(cfg.cli.slice(1))}` : q(cfg.cli)
  const env = cfg.fakeRoot ? `TMP_CLEAN_BASE=${q(cfg.fakeRoot)} ` : ''
  // 마커는 printf 인자로 쪼개 써서, 터미널이 되돌려 보여 주는 명령줄과 섞이지 않는다.
  const body = `${env}python3 ${cli} ${args.join(' ')}`
  return `printf '@@TC%s\\n' B-${tag}; ${body}; printf '\\n@@TC%s\\n' E-${tag}`
}

/** 명령을 새 터미널에서 돌리고 마커 사이 줄을 돌려준다. 끝나면 터미널을 닫는다. */
async function run(cfg: Cfg, args: string[]): Promise<string[]> {
  const tag = Math.random().toString(36).slice(2, 10)
  const created = await orcaJson(cfg, [
    'terminal', 'create', '--worktree', `path:${cfg.workspacePath}`, '--title', 'tmp-clean', '--command', shellLine(cfg, tag, args)
  ])
  const handle: string = created.terminal.handle
  try {
    const t0 = Date.now()
    while (Date.now() - t0 < TIMEOUT_MS) {
      await sleep(400)
      const r = await orcaJson(cfg, ['terminal', 'read', '--terminal', handle, '--limit', '2000'])
      const lines: string[] = r.terminal.tail ?? []
      const b = lines.findIndex((l) => l.includes(`@@TCB-${tag}`))
      const e = lines.findIndex((l) => l.includes(`@@TCE-${tag}`))
      if (b >= 0 && e > b) return lines.slice(b + 1, e)
    }
    throw fail('CLI 응답이 90초 안에 오지 않았습니다.')
  } finally {
    await orcaJson(cfg, ['terminal', 'close', '--terminal', handle]).catch(() => undefined)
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
  // 한 번에 하나만(줄 세운다): 동시에 두 번 지우거나 조회하지 않는다. 패널이 둘 열려도 오류 대신 차례를 기다린다.
  let tail: Promise<unknown> = Promise.resolve()
  const exclusive = <T,>(fn: () => Promise<T>): Promise<T> => {
    const r = tail.then(fn, fn)
    tail = r.catch(() => undefined)
    return r
  }

  orca.panels.handle('tmp.scan', (input) =>
    exclusive(async () => {
      const cfg = await config(orca)
      return parseScan(await run(cfg, scanArgs(input?.category, input?.offset)))
    })
  )

  orca.panels.handle('tmp.clean', () =>
    exclusive(async () => {
      const cfg = await config(orca)
      return parseDelete(await run(cfg, ['clean', '--json', '--brief']))
    })
  )

  orca.panels.handle('tmp.delete', ({ paths }) =>
    exclusive(async () => {
      if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || /[\u0000-\u001f]/.test(p)))
        throw fail('지울 경로가 올바르지 않습니다.')
      const cfg = await config(orca)
      const total: DeleteData = { deleted_count: 0, freed_bytes: 0, refused_count: 0, refused: [] }
      for (const batch of batches(paths)) {
        const r = parseDelete(await run(cfg, ['delete', '--json', '--brief', ...batch.map(q)]))
        total.deleted_count += r.deleted_count
        total.freed_bytes += r.freed_bytes
        total.refused_count += r.refused_count
        total.refused.push(...r.refused)
      }
      return total
    })
  )
}
