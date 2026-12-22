import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Cipher {
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

/** Куда сообщать о проблемах с файлами (в приложении — журнал). */
export const storeLog: { write: (msg: string, err?: unknown) => void } = { write: () => undefined }

/** Файл ненадолго занят антивирусом, резервным копированием или индексатором. */
const isBusy = (e: unknown): boolean => ['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/** Короткое ожидание: чтение и запись настроек синхронные. */
function pause(ms: number): void {
  const until = Date.now() + ms
  while (Date.now() < until) {
    /* ждём */
  }
}

/** Повтор после сбоя записи (нет места, файл занят). */
const RETRY_SAVE_MS = 10_000

/**
 * Простое JSON-хранилище в файле. Запись атомарная (через временный файл).
 * Если передан cipher, файл шифруется (в Electron это safeStorage/DPAPI).
 * Сбой записи не роняет приложение: данные остаются в памяти, запись повторяется позже.
 */
export class JsonFile<T extends object> {
  private data: T
  /** Файл есть, но прочитать его не дали: без копии поверх него не пишем. */
  private unread = false
  private retry: NodeJS.Timeout | null = null

  constructor(
    private readonly path: string,
    private readonly defaults: () => T,
    private readonly cipher?: Cipher
  ) {
    this.data = this.load()
  }

  get(): T {
    return this.data
  }

  set(next: T): void {
    this.data = next
    this.save()
  }

  update(fn: (draft: T) => void): T {
    fn(this.data)
    this.save()
    return this.data
  }

  private load(): T {
    if (!existsSync(this.path)) return this.defaults()
    let raw: Buffer | undefined
    for (let i = 0; !raw; i++) {
      try {
        raw = readFileSync(this.path)
      } catch (e) {
        // Занятый файл — не повреждённый: ждём (до ~1,5 с), а не начинаем с чистых настроек.
        if (isBusy(e) && i < 15) {
          pause(100)
          continue
        }
        storeLog.write(`[store] cannot read ${this.path}`, e)
        this.unread = true
        return this.defaults()
      }
    }
    try {
      const text = this.cipher ? this.cipher.decrypt(raw) : raw.toString('utf8')
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      return { ...this.defaults(), ...(parsed as Partial<T>) }
    } catch {
      // Не удалось прочитать (повреждение, смена ключа DPAPI): сохраняем копию, чтобы данные можно было восстановить.
      try {
        renameSync(this.path, `${this.path}.corrupt-${Date.now()}`)
      } catch {
        /* не получилось переименовать — просто начинаем с чистого */
      }
      return this.defaults()
    }
  }

  private save(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    try {
      this.write()
    } catch (e) {
      storeLog.write(`[store] cannot save ${this.path}`, e)
      this.retry = setTimeout(() => this.save(), RETRY_SAVE_MS)
      this.retry.unref?.()
    }
  }

  private write(): void {
    if (this.unread) {
      copyFileSync(this.path, `${this.path}.backup-${Date.now()}`)
      this.unread = false
    }
    mkdirSync(dirname(this.path), { recursive: true })
    const text = JSON.stringify(this.data, null, 2)
    const tmp = `${this.path}.tmp`
    // fsync до переименования: после отключения питания файл не окажется пустым.
    const fd = openSync(tmp, 'w')
    try {
      const buf = this.cipher ? this.cipher.encrypt(text) : Buffer.from(text, 'utf8')
      for (let at = 0; at < buf.length; ) at += writeSync(fd, buf, at)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // Антивирус может ненадолго держать файл: несколько попыток переименования.
    for (let i = 0; ; i++) {
      try {
        renameSync(tmp, this.path)
        return
      } catch (e) {
        if (i >= 4 || !isBusy(e)) throw e
        pause(50 * (i + 1))
      }
    }
  }
}

/** Глубокое слияние частичного объекта в целый (массивы заменяются целиком). */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined) return base
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch) || typeof base !== 'object' || base === null) {
    return patch as T
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (!(k in out)) continue
    out[k] = deepMerge(out[k], v)
  }
  return out as T
}
