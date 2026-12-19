import { app, net, session } from 'electron'
import { CancellationToken } from 'electron-updater'
import type { ProgressInfo } from 'electron-updater'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { startupLog } from './startupLog'

/**
 * 可断点续传的更新包下载器（SPEC-update-resume-download）。
 *
 * 为什么不用 electron-updater 自带的下载：它的 `ElectronHttpExecutor.download` 是一次性流式下载，
 * 连接被重置/超时后整次失败，也没有 Range 续传，只能从 0 重下（国内开加速器时很常见）。
 * 这里实现同签名 `download(url, destination, options)`，在运行时替换
 * `autoUpdater.httpExecutor.download`，下载完成后仍交给 electron-updater 走
 * `update-downloaded` → `quitAndInstall` 原流程。
 *
 * 关键取舍：
 * - 半截文件放在 `<updater 缓存目录>\resume\download.part`，不放 electron-updater 的 `pending`：
 *   它取消/出错时会清空 `pending`，断点必须独立保存才能续传。
 * - 网络栈用 Electron `net.request`（与更新检查同一套系统代理），加速器/系统代理照常生效。
 * - 只用最基础的 Range / If-Range：GitHub Release 资产是静态对象，支持按字节续传；
 *   服务端若忽略 Range 返回 200，就清空半截文件从头写，而不是把整包拼坏。
 */

export interface HttpDownloadOptions {
  headers?: Record<string, string>
  cancellationToken: CancellationToken
  sha512?: string
  sha2?: string
  onProgress?: (info: ProgressInfo) => void
  /** 仅探针/测试用：覆盖「多久没收到数据算卡死」 */
  idleTimeoutMs?: number
}

interface ResumeMeta {
  version: string
  url: string
  sha512: string
  total: number
  etag?: string
  lastModified?: string
}

const DEFAULT_IDLE_TIMEOUT_MS = 30_000
/** 连续多少次「一点进展都没有」的失败后放弃（有进展就清零，不断重试） */
const MAX_STALLED_RETRIES = 5
/** 单次下载调用的请求次数上限，防极端情况下死循环 */
const MAX_ATTEMPTS = 200
const PROGRESS_INTERVAL_MS = 500
const MAX_REDIRECTS = 5

let targetVersion = ''

export function setDownloadTargetVersion(version: string): void {
  targetVersion = version
}

/** electron-updater 的缓存根目录（Windows 为 %LOCALAPPDATA%\<app.name>-updater） */
export function getUpdateCacheDir(): string {
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  return join(base, `${app.name}-updater`)
}

function resumeDir(): string {
  return join(getUpdateCacheDir(), 'resume')
}

function partialPath(): string {
  return join(resumeDir(), 'download.part')
}

function metaPath(): string {
  return join(resumeDir(), 'meta.json')
}

/** 清掉断点数据（用户点「取消」或完成校验后调用） */
export function clearResumeDownload(): void {
  try {
    rmSync(resumeDir(), { recursive: true, force: true })
  } catch (e) {
    startupLog(`update: clear resume failed ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 当前断点在磁盘上的完成百分比，用于「继续下载」时不让进度先跳回 0% */
export function readResumePercent(version: string): number {
  try {
    const meta = JSON.parse(readFileSync(metaPath(), 'utf8')) as Partial<ResumeMeta>
    if (meta.version !== version || typeof meta.total !== 'number' || meta.total <= 0) return 0
    const size = fileSize(partialPath())
    if (size <= 0 || size > meta.total) return 0
    return Math.max(0, Math.min(99, Math.floor((size / meta.total) * 100)))
  } catch {
    return 0
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function readMeta(): ResumeMeta | null {
  try {
    const raw = JSON.parse(readFileSync(metaPath(), 'utf8')) as Partial<ResumeMeta>
    if (
      typeof raw.url !== 'string' ||
      typeof raw.sha512 !== 'string' ||
      typeof raw.total !== 'number'
    ) {
      return null
    }
    return {
      version: typeof raw.version === 'string' ? raw.version : '',
      url: raw.url,
      sha512: raw.sha512,
      total: raw.total,
      etag: typeof raw.etag === 'string' ? raw.etag : undefined,
      lastModified: typeof raw.lastModified === 'string' ? raw.lastModified : undefined
    }
  } catch {
    return null
  }
}

function headerOf(headers: Record<string, string | string[]>, name: string): string | undefined {
  const value = headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

function parseContentLength(headers: Record<string, string | string[]>): number {
  const raw = headerOf(headers, 'content-length')
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 ? n : 0
}

function parseContentRange(
  headers: Record<string, string | string[]>
): { start: number; end: number; total: number } | null {
  const raw = headerOf(headers, 'content-range')
  if (!raw) return null
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(raw.trim())
  if (!m) return null
  const start = Number(m[1])
  const end = Number(m[2])
  const total = m[3] === '*' ? 0 : Number(m[3])
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return { start, end, total: Number.isFinite(total) ? total : 0 }
}

function netSession(): Electron.Session {
  return session.fromPartition('electron-updater', { cache: false })
}

/**
 * 借 electron-updater 自己的 CancellationToken 产出一个它认得的 CancellationError。
 * 不直接 import builder-util-runtime：它不在 package.json 依赖里，打包时可能被内联成另一份副本，
 * 导致 electron-updater 的 `instanceof CancellationError` 判断失败、把取消误报成错误。
 */
function rejectCancelled(): Promise<never> {
  const token = new CancellationToken()
  token.cancel()
  return token.createPromise<never>(() => {})
}

/** 可区分「重试也没用」的错误（如 404 / 无效地址），外层不重试 */
class FatalDownloadError extends Error {}

function waitOrCancel(ms: number, token: CancellationToken): Promise<void> {
  if (token.cancelled) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      token.removeListener('cancel', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    token.once('cancel', finish)
  })
}

function hashFile(path: string, encoding: 'hex' | 'base64'): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(path, { highWaterMark: 1024 * 1024 })
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest(encoding)))
  })
}

interface FetchParams {
  url: string
  partPath: string
  options: HttpDownloadOptions
  existingMeta: ResumeMeta | null
  totalHint: number
  onMeta: (patch: Partial<ResumeMeta>) => void
}

/**
 * 发一次 HTTP 请求把数据追加/写入 partPath，直到响应完整结束。
 * 失败（网络断开、提前结束、超时、取消）都 reject，由外层按磁盘实际大小发起下一次 Range 续传。
 */
function fetchAttempt(p: FetchParams): Promise<void> {
  const token = p.options.cancellationToken
  const idleTimeoutMs = p.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const baseHeaders: Record<string, string> = {
    ...(p.options.headers ?? {}),
    // 不让中间层压缩，否则 Range 的字节偏移对不上原始文件
    'Accept-Encoding': 'identity'
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false
    let rejected = false
    let currentRequest: Electron.ClientRequest | null = null
    let idleTimer: NodeJS.Timeout | null = null
    let ws: ReturnType<typeof createWriteStream> | null = null
    let lastWriteStream: Transform | null = null

    const cleanup = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      token.removeListener('cancel', onCancel)
    }

    const rejectOnce = (err: Error): void => {
      if (rejected) return
      rejected = true
      reject(err)
    }

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        currentRequest?.abort()
      } catch {
        /* 已关闭 */
      }
      try {
        lastWriteStream?.destroy()
      } catch {
        /* ignore */
      }
      const stream = ws
      ws = null
      if (stream && !stream.closed) {
        // 等写流真正关闭再 reject：外层立刻会 stat 半截文件并发下一次 Range，
        // 不能让旧流里还没落盘的字节晚到，否则续传位置会对不上。
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          clearTimeout(timer)
          rejectOnce(err)
        }
        const timer = setTimeout(finish, 1000)
        stream.once('close', finish)
        try {
          stream.destroy()
        } catch {
          finish()
        }
      } else {
        try {
          stream?.destroy()
        } catch {
          /* ignore */
        }
        rejectOnce(err)
      }
    }

    const succeed = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }

    const onCancel = (): void => {
      fail(new Error('cancelled'))
    }
    if (token.cancelled) {
      reject(new Error('cancelled'))
      return
    }
    token.once('cancel', onCancel)

    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        fail(new Error(`ETIMEDOUT: 下载超过 ${Math.round(idleTimeoutMs / 1000)} 秒没有收到数据`))
      }, idleTimeoutMs)
    }

    const startRequest = (targetUrl: string, redirectsLeft: number): void => {
      if (settled) return
      let parsed: URL
      try {
        parsed = new URL(targetUrl)
      } catch {
        fail(new FatalDownloadError(`无效的下载地址：${targetUrl}`))
        return
      }

      const sizeOnDisk = fileSize(p.partPath)
      const headers: Record<string, string> = { ...baseHeaders }
      if (sizeOnDisk > 0) {
        headers.Range = `bytes=${sizeOnDisk}-`
        const validator = p.existingMeta?.etag || p.existingMeta?.lastModified
        if (validator) headers['If-Range'] = validator
      }

      let movedOn = false
      const request = net.request({
        url: parsed.toString(),
        method: 'GET',
        redirect: 'manual',
        headers,
        session: netSession()
      })
      currentRequest = request
      armIdle()

      const followRedirect = (location: string): void => {
        if (settled || movedOn) return
        movedOn = true
        try {
          request.abort()
        } catch {
          /* ignore */
        }
        if (redirectsLeft <= 0) {
          fail(new Error(`Too many redirects (> ${MAX_REDIRECTS})`))
          return
        }
        let nextUrl: string
        try {
          nextUrl = new URL(location, parsed).toString()
        } catch {
          fail(new FatalDownloadError(`无效的重定向地址：${location}`))
          return
        }
        startRequest(nextUrl, redirectsLeft - 1)
      }

      request.on('redirect', (_statusCode, _method, redirectUrl) => {
        followRedirect(redirectUrl)
      })
      request.on('error', (err) => {
        if (movedOn || settled) return
        fail(err instanceof Error ? err : new Error(String(err)))
      })
      request.on('abort', () => {
        if (movedOn || settled) return
        fail(new Error('下载请求被中止'))
      })

      request.on('response', (response) => {
        if (movedOn || settled) return
        const status = response.statusCode
        const statusMessage = response.statusMessage || ''
        const location = headerOf(response.headers, 'location')

        if (status >= 300 && status < 400 && location) {
          followRedirect(location)
          return
        }
        if (status === 416) {
          // 本地的半截文件和服务端对不上：清掉重来
          rmSync(p.partPath, { force: true })
          fail(new Error('续传位置无效，重新下载'))
          return
        }
        if (status >= 400) {
          const message = `Cannot download "${parsed.toString()}", status ${status}: ${statusMessage}`
          const retryable = status >= 500 || status === 408 || status === 429
          fail(retryable ? new Error(message) : new FatalDownloadError(message))
          return
        }
        if (status !== 200 && status !== 206) {
          fail(new FatalDownloadError(`Cannot download "${parsed.toString()}", 意外状态码 ${status}`))
          return
        }

        const diskBefore = fileSize(p.partPath)
        let append = false
        let startOffset = 0
        let expected = 0
        let total = 0
        const contentLength = parseContentLength(response.headers)

        if (status === 206) {
          const range = parseContentRange(response.headers)
          if (!range || range.start !== diskBefore) {
            rmSync(p.partPath, { force: true })
            fail(new Error('服务端返回的续传区间与本地不一致，重新下载'))
            return
          }
          append = diskBefore > 0
          startOffset = range.start
          expected = range.end - range.start + 1
          total = range.total || p.totalHint || diskBefore + expected
        } else {
          // 200：服务端忽略了 Range（或不支持 Range），只能从 0 重写
          if (diskBefore > 0) {
            startupLog(`update: server ignored Range, restart from 0 (${diskBefore} bytes dropped)`)
          }
          append = false
          startOffset = 0
          expected = contentLength
          total = contentLength || 0
        }

        p.onMeta({
          total,
          etag: headerOf(response.headers, 'etag'),
          lastModified: headerOf(response.headers, 'last-modified')
        })

        const startedAt = Date.now()
        let lastEmit = startedAt
        let deltaBytes = 0
        let received = 0
        let responseEnded = false
        let writeFinished = false

        const emitProgress = (force: boolean): void => {
          const onProgress = p.options.onProgress
          if (!onProgress) return
          const now = Date.now()
          if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return
          const transferred = startOffset + received
          const knownTotal = total > 0 ? total : 0
          const elapsedSec = Math.max(0.001, (now - startedAt) / 1000)
          onProgress({
            total: knownTotal > 0 ? knownTotal : transferred,
            delta: deltaBytes,
            transferred,
            percent: knownTotal > 0 ? Math.min(100, (transferred / knownTotal) * 100) : 0,
            bytesPerSecond: Math.round(received / elapsedSec)
          })
          lastEmit = now
          deltaBytes = 0
        }

        const finishIfReady = (): void => {
          if (settled || !responseEnded || !writeFinished) return
          emitProgress(true)
          if (expected > 0 && received < expected) {
            fail(new Error(`下载不完整（${received}/${expected} 字节）`))
            return
          }
          succeed()
        }

        const counter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            if (token.cancelled) {
              callback(new Error('cancelled'))
              return
            }
            if (settled) {
              callback()
              return
            }
            armIdle()
            received += chunk.length
            deltaBytes += chunk.length
            emitProgress(false)
            callback(null, chunk)
          }
        })
        lastWriteStream = counter
        ws = createWriteStream(p.partPath, { flags: append ? 'a' : 'w' })
        ws.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err)))
        })
        ws.on('finish', () => {
          writeFinished = true
          finishIfReady()
        })
        counter.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err)))
        })
        response.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err)))
        })
        response.on('aborted', () => {
          fail(new Error('下载连接被中断'))
        })
        response.on('end', () => {
          responseEnded = true
          finishIfReady()
        })

        const readable = response as unknown as NodeJS.ReadableStream
        readable.pipe(counter).pipe(ws)
      })

      request.end()
    }

    startRequest(p.url, MAX_REDIRECTS)
  })
}

/**
 * 与 electron-updater `ElectronHttpExecutor.download` 同签名。
 * 下载前先看 resume\download.part 有没有同一文件的断点，有就带 Range 接着下；
 * 断线/超时若本次有进展就自动续传，连续多次无进展才抛错。成功后校验 sha512，
 * 把完成文件移动到 destination（electron-updater 的临时文件路径）。
 */
export async function resumableDownload(
  url: URL | string,
  destination: string,
  options: HttpDownloadOptions
): Promise<string> {
  const token = options.cancellationToken
  if (token.cancelled) return await rejectCancelled()

  const urlStr = typeof url === 'string' ? url : url.toString()
  const expectedSha = options.sha512 ?? ''
  const dir = resumeDir()
  mkdirSync(dir, { recursive: true })
  const partFile = partialPath()
  const metaFile = metaPath()

  let meta = readMeta()
  const existingSize = fileSize(partFile)
  const usable =
    meta !== null &&
    meta.url === urlStr &&
    meta.sha512 === expectedSha &&
    (meta.total <= 0 || existingSize <= meta.total)
  if (!usable) {
    if (existingSize > 0 || meta !== null) {
      startupLog('update: resume data does not match target, start from 0')
    }
    rmSync(partFile, { force: true })
    rmSync(metaFile, { force: true })
    meta = null
  }
  let total = meta?.total ?? 0

  const writeMeta = (): void => {
    if (!meta) return
    try {
      writeFileSync(metaFile, JSON.stringify(meta), 'utf8')
    } catch (e) {
      startupLog(`update: write resume meta failed ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  if (existingSize > 0 && total > 0) {
    startupLog(`update: resume from ${existingSize}/${total} bytes (${Math.floor((existingSize / total) * 100)}%)`)
  }

  let stalled = 0
  let attempts = 0
  let lastError: unknown = null

  while (attempts < MAX_ATTEMPTS) {
    if (token.cancelled) return await rejectCancelled()
    const offsetAtStart = fileSize(partFile)
    if (total > 0 && offsetAtStart === total) break
    if (total > 0 && offsetAtStart > total) {
      rmSync(partFile, { force: true })
      rmSync(metaFile, { force: true })
      meta = null
      total = 0
    }

    attempts += 1
    try {
      await fetchAttempt({
        url: urlStr,
        partPath: partFile,
        options,
        existingMeta: meta,
        totalHint: total,
        onMeta: (patch) => {
          meta = {
            ...(meta ?? { version: targetVersion, url: urlStr, sha512: expectedSha, total: 0 }),
            ...patch
          }
          if (!meta.url) meta.url = urlStr
          if (!meta.sha512) meta.sha512 = expectedSha
          total = meta.total
          writeMeta()
        }
      })

      const nowSize = fileSize(partFile)
      if (total > 0 && nowSize > total) {
        throw new Error(`下载文件超出预期大小（${nowSize}/${total}）`)
      }
      if (total > 0 && nowSize < total) {
        // 服务端只返回了一段（少见），接着要剩下的
        if (nowSize <= offsetAtStart) throw new Error('下载没有取得进展')
        stalled = 0
        continue
      }
      break
    } catch (e) {
      if (token.cancelled) return await rejectCancelled()
      if (e instanceof FatalDownloadError) throw e
      lastError = e
      const nowSize = fileSize(partFile)
      const madeProgress = nowSize > offsetAtStart || (total > 0 && nowSize >= total)
      if (madeProgress) stalled = 0
      else stalled += 1
      const raw = e instanceof Error ? e.message : String(e)
      startupLog(
        `update: download interrupted at ${nowSize}/${total || '?'} (${raw}), attempt ${attempts}, stalled ${stalled}`
      )
      if (stalled > MAX_STALLED_RETRIES) throw e
      const delayMs = Math.min(8000, 1000 * Math.pow(2, Math.max(0, stalled - 1)))
      await waitOrCancel(delayMs, token)
    }
  }

  if (token.cancelled) return await rejectCancelled()
  if (attempts >= MAX_ATTEMPTS) {
    throw lastError instanceof Error ? lastError : new Error('下载重试次数过多')
  }

  const finalSize = fileSize(partFile)
  if (total > 0 && finalSize !== total) {
    throw new Error(`下载不完整（${finalSize}/${total} 字节）`)
  }

  if (expectedSha) {
    const useHex = expectedSha.length === 128 && !/[+Z=]/.test(expectedSha)
    const actual = await hashFile(partFile, useHex ? 'hex' : 'base64')
    const normalizedExpected = useHex ? expectedSha.toLowerCase() : expectedSha
    const normalizedActual = useHex ? actual.toLowerCase() : actual
    if (normalizedExpected !== normalizedActual) {
      rmSync(partFile, { force: true })
      rmSync(metaFile, { force: true })
      const err = new Error(
        `sha512 checksum mismatch, expected ${expectedSha}, got ${actual}`
      ) as Error & { code?: string }
      err.code = 'ERR_CHECKSUM_MISMATCH'
      throw err
    }
  }

  mkdirSync(dirname(destination), { recursive: true })
  rmSync(destination, { force: true })
  renameSync(partFile, destination)
  rmSync(dir, { recursive: true, force: true })
  startupLog(`update: resumable download finished (${finalSize} bytes)`)
  return destination
}
