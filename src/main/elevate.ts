import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface ElevatedResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  steps?: string[]
}

/**
 * Строка в одинарных кавычках PowerShell (внутри '' — экранированная кавычка). Типографские ‘ ’ ‚ ‛ PowerShell
 * тоже считает одинарными кавычками: путь вида C:\Users\O’Brien без удвоения ломал скрипт настройки.
 */
export const psQuote = (s: string): string => `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`

const SYSTEM32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
/** Программы Windows — по полному пути: PATH у пользователя может быть каким угодно. */
const SYSTEM_TOOLS: Record<string, string> = {
  'powershell.exe': join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  'sc.exe': join(SYSTEM32, 'sc.exe'),
  ping: join(SYSTEM32, 'ping.exe'),
  arp: join(SYSTEM32, 'arp.exe'),
  netsh: join(SYSTEM32, 'netsh.exe'),
  powercfg: join(SYSTEM32, 'powercfg.exe'),
  'powercfg.exe': join(SYSTEM32, 'powercfg.exe')
}

export function run(file: string, args: string[], timeoutMs = 15000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(SYSTEM_TOOLS[file] ?? file, args, { windowsHide: true, timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number(err.code) : 1) : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

const encode = (script: string): string => Buffer.from(script, 'utf16le').toString('base64')

/** Код выхода внешнего PowerShell, когда пользователь отказался в окне UAC (ERROR_CANCELLED). */
const UAC_CANCELLED = 1223

/**
 * Командная строка Windows — не больше 32 767 символов, а скрипт идёт в -EncodedCommand (UTF-16 и base64:
 * каждый символ скрипта становится почти тремя). Поэтому комментарии и отступы перед кодированием убираем
 * (в скрипте не должно быть многострочных строк), а длину проверяем заранее.
 */
export function minifyPs(script: string): string {
  return script
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .join('\n')
}

/** Предел командной строки Windows (32 767) с запасом на путь к powershell.exe и кавычки. */
export const MAX_ELEVATED_COMMAND = 30_000

/**
 * Команда внешнего PowerShell (-Command): поднимает права и запускает скрипт с параметрами.
 * Сама она идёт открытым текстом, а не ещё раз в base64 (это раздувало её до 7 символов на символ скрипта
 * и в 0.7 упёрлось в предел — spawn ENAMETOOLONG). Двойных кавычек в ней нет: параметры — внутри base64,
 * поэтому командная строка собирается без экранирования.
 */
export function elevatedCommand(script: string, params: Record<string, string | boolean>, resultPath: string): string {
  const header = Object.entries({ ...params, ResultFile: resultPath })
    .map(([k, v]) => `$${k} = ${typeof v === 'boolean' ? (v ? '$true' : '$false') : psQuote(v)}`)
    .join('\n')
  const inner = encode(`$ProgressPreference = 'SilentlyContinue'\n${header}\n${minifyPs(script)}`)

  const outer =
    `$ProgressPreference = 'SilentlyContinue'; ` +
    `try { $p = Start-Process -FilePath ${psQuote(SYSTEM_TOOLS['powershell.exe'])} -Verb RunAs -Wait -PassThru -WindowStyle Hidden ` +
    `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${inner}'); exit $p.ExitCode } ` +
    // PowerShell 5.1 оборачивает отказ в UAC в InvalidOperationException: код 1223 ищем по всей цепочке исключений.
    `catch { $e = $_.Exception; while ($e) { if ($e.NativeErrorCode -eq ${UAC_CANCELLED} -or $e.HResult -eq -2147023673 -or $e.Message -match 'canceled by the user|cancelled by the user|отменена пользователем') { exit ${UAC_CANCELLED} }; $e = $e.InnerException }; ` +
    `[Console]::Error.WriteLine($_.Exception.Message); exit 2 }`
  return outer
}

/**
 * Запускает PowerShell-скрипт с правами администратора (одно окно UAC).
 * Скрипт передаётся целиком через -EncodedCommand, а не файлом во временной папке:
 * его нельзя подменить между записью и подтверждением UAC.
 * Параметры подставляются как переменные PowerShell в начало скрипта. В переменной $ResultFile
 * скрипт должен записать JSON вида { ok, error?, steps? }.
 */
export async function runElevatedScript(
  script: string,
  params: Record<string, string | boolean>,
  timeoutMs = 10 * 60_000
): Promise<ElevatedResult> {
  const resultPath = join(tmpdir(), `streamly-${randomUUID()}.json`)
  const command = elevatedCommand(script, params, resultPath)
  // Длиннее CreateProcess не запустит (spawn ENAMETOOLONG): хост «не включается» без понятной причины.
  if (command.length > MAX_ELEVATED_COMMAND) return { ok: false, error: `elevated script is too long (${command.length} chars)` }

  try {
    const res = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], timeoutMs)
    if (res.code === UAC_CANCELLED) return { ok: false, cancelled: true }
    if (res.code === 3) return { ok: false, error: 'result path is a reparse point' }
    try {
      const text = readFileSync(resultPath, 'utf8').replace(/^﻿/, '')
      return JSON.parse(text) as ElevatedResult
    } catch {
      return { ok: false, error: res.stderr.trim() || `exit ${res.code}` }
    }
  } finally {
    rmSync(resultPath, { force: true })
  }
}
