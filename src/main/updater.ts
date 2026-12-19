import { app, BrowserWindow, ipcMain, net, Notification, powerMonitor, shell } from 'electron'
import { autoUpdater, CancellationToken } from 'electron-updater'
import type { UpdateInfo, ProgressInfo } from 'electron-updater'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserChoice, UpdateState } from '../shared/types'
import { runPowerShell } from './runPs'
import {
  clearResumeDownload,
  getUpdateCacheDir,
  readResumePercent,
  resumableDownload,
  setDownloadTargetVersion
} from './resumableDownload'
import { openSettings } from './settingsWindow'
import { startupLog } from './startupLog'

/**
 * 应用内自动更新（SPEC-auto-update，用户 2026-11-18 选「先问再下」）。
 *
 * 为什么用 electron-updater：项目是 electron-builder 打的标准 NSIS + 公开 GitHub Release，
 * 更新器需要的 latest.yml / blockmap 打包时已经生成，自写一套下载与安装只会多一份要维护的代码。
 *
 * 关键取舍：
 * - `autoDownload = false`：发现新版本只提示，120 MB 流量要用户点了才下载。
 * - `autoInstallOnAppQuit = false`：没点「重启并安装」就绝不偷偷装，避免正在写日程时被重启。
 * - 开发版（`app.isPackaged === false`）完全不碰 autoUpdater：它没有 app-update.yml，
 *   调了只会抛英文错误，界面统一显示「开发版不检查更新」。
 * - 失败不弹窗、不打断：只在设置页状态里写明原因，并留「打开发布页」的降级出口。
 */

/** 启动后多久做第一次静默检查（避开启动时的窗口/托盘初始化） */
const FIRST_CHECK_DELAY_MS = 60_000
/**
 * 周期检查（2026-11-19 用户定 4 小时）。
 * 岛通常长期挂在托盘里、用睡眠代替关机，只在启动时查一次会让更新永远查不到
 * （0.1.13 → 0.1.14 用户反馈「基本没有弹过更新」）。
 */
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
/** 系统从睡眠唤醒后多久补查（合盖睡眠不会触发进程重启，只能靠事件补） */
const RESUME_CHECK_DELAY_MS = 30_000
/** 单次检查失败后的重试间隔；两次都不行就等下一个 4 小时周期 */
const RETRY_DELAYS_MS = [10 * 60 * 1000, 30 * 60 * 1000]
/** 降级出口：打不开更新器时让用户自己下 */
const RELEASE_PAGE = 'https://github.com/XC-Jack/lingdong-island/releases/latest'
/** 指定版本安装包的 GitHub 直链（文件名规则由 build.artifactName 固定） */
const ASSET_URL = (version: string): string =>
  `https://github.com/XC-Jack/lingdong-island/releases/download/v${version}/Lingdong-Island-Setup-${version}.exe`

/**
 * e2e 专用：`ISLAND_FAKE_UPDATE` = 一段 UpdateState JSON，直接把状态置成指定值。
 * 开发版不检查更新、也不会有「直接下载」按钮，而浏览器选择菜单必须在这个按钮上验证；
 * 生产环境不会设置该变量，行为与现在完全一致。
 */
const FAKE_UPDATE: UpdateState | null = (() => {
  const raw = process.env.ISLAND_FAKE_UPDATE
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as UpdateState
    return v && typeof v === 'object' && typeof v.stage === 'string' ? v : null
  } catch {
    return null
  }
})()

/** 主进程内部使用的浏览器记录：命令行模板不交给渲染层 */
interface BrowserLaunch {
  id: string
  name: string
  exe: string
  args: string[]
  isDefault: boolean
}

/** 浏览器注册表很少变；一次枚举约 0.4 秒，缓存 5 分钟足够 */
const BROWSER_CACHE_MS = 5 * 60 * 1000
let browserCache: { at: number; list: BrowserLaunch[] } | null = null

/**
 * 读取系统登记的浏览器（SPEC-pick-download-browser）。
 * 数据源与 Windows「默认应用」用的是同一套 StartMenuInternet 注册表；
 * 用 PowerShell 而不是 reg.exe，是因为浏览器名可能是中文（豆包/夸克），
 * reg.exe 按控制台代码页输出，Node 按 UTF-8 读会乱码。
 */
const LIST_BROWSERS_PS = `
$ErrorActionPreference = 'SilentlyContinue'
$roots = @('HKLM:\\SOFTWARE\\Clients\\StartMenuInternet', 'HKCU:\\SOFTWARE\\Clients\\StartMenuInternet')
$out = New-Object System.Collections.ArrayList
$progId = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice').ProgId
foreach ($root in $roots) {
  if (-not (Test-Path $root)) { continue }
  Get-ChildItem $root | ForEach-Object {
    $key = $_.PSChildName
    $cmdPath = Join-Path $_.PSPath 'shell\\open\\command'
    if (-not (Test-Path $cmdPath)) { return }
    $cmd = (Get-Item $cmdPath).GetValue('')
    if (-not $cmd) { return }
    $name = (Get-Item $_.PSPath).GetValue('')
    if (-not $name) {
      $cap = Join-Path $_.PSPath 'Capabilities'
      if (Test-Path $cap) { $name = (Get-Item $cap).GetValue('ApplicationName') }
    }
    if (-not $name) { $name = $key }
    $httpProg = $null
    $ua = Join-Path $_.PSPath 'Capabilities\\URLAssociations'
    if (Test-Path $ua) { $httpProg = (Get-Item $ua).GetValue('http') }
    [void]$out.Add([pscustomobject]@{ key = $key; name = $name; command = $cmd; httpProgId = $httpProg })
  }
}
@{ defaultProgId = $progId; browsers = @($out) } | ConvertTo-Json -Depth 4 -Compress
`

/** 按 Windows 命令行习惯切分：双引号内保留空格 */
function tokenizeCommandLine(cmd: string): string[] {
  const tokens: string[] = []
  let cur = ''
  let quoted = false
  for (const ch of cmd) {
    if (ch === '"') {
      quoted = !quoted
      continue
    }
    if (ch === ' ' && !quoted) {
      if (cur) tokens.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur) tokens.push(cur)
  return tokens
}

/**
 * 从注册命令里拆出 exe 与固定参数。
 * 少数注册项（如 IE）不把含空格的路径加引号，所以从短到长拼前缀，
 * 用 existsSync 找出真正存在的那一段，剩下的才算参数。
 */
function splitCommand(cmd: string): { exe: string; args: string[] } | null {
  const tokens = tokenizeCommandLine(cmd)
  for (let n = 1; n <= tokens.length; n++) {
    const candidate = tokens.slice(0, n).join(' ')
    if (existsSync(candidate)) return { exe: candidate, args: tokens.slice(n) }
  }
  return null
}

async function loadBrowsers(): Promise<BrowserLaunch[]> {
  if (browserCache && Date.now() - browserCache.at < BROWSER_CACHE_MS) return browserCache.list
  let raw = ''
  try {
    raw = await runPowerShell(LIST_BROWSERS_PS, 8000)
  } catch (e) {
    startupLog(`update: list browsers failed ${e instanceof Error ? e.message : String(e)}`)
    // 失败不缓存：下次打开菜单立刻重试，而不是让用户 5 分钟里只剩默认项
    browserCache = null
    return []
  }
  let parsed: { defaultProgId?: string; browsers?: Array<Record<string, unknown>> }
  try {
    parsed = JSON.parse(raw)
  } catch {
    startupLog(`update: list browsers bad json ${raw.slice(0, 120)}`)
    browserCache = null
    return []
  }
  const defaultProgId = String(parsed.defaultProgId ?? '').toLowerCase()
  const list: BrowserLaunch[] = []
  const seen = new Set<string>()
  for (const b of parsed.browsers ?? []) {
    const command = typeof b.command === 'string' ? b.command.trim() : ''
    if (!command) continue
    const parts = splitCommand(command)
    if (!parts) continue
    // Windows 11 上 IE 注册项还在，但打开会被系统重定向到 Edge，列出来只会误导
    if (/[\\/]iexplore\.exe$/i.test(parts.exe)) continue
    // 同一个 exe 可能在 HKLM/HKCU 各注册一次，只留第一条（HKLM 在前）
    const dedupeKey = parts.exe.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const name =
      (typeof b.name === 'string' && b.name.trim()) ||
      (typeof b.key === 'string' && b.key.trim()) ||
      parts.exe
    list.push({
      id: parts.exe,
      name,
      exe: parts.exe,
      args: parts.args,
      isDefault: defaultProgId !== '' && String(b.httpProgId ?? '').toLowerCase() === defaultProgId
    })
  }
  browserCache = { at: Date.now(), list }
  startupLog(`update: browsers ${list.map((b) => b.name).join(' / ') || 'none'}`)
  return list
}

/** 给渲染层的浏览器列表（不含命令行） */
export async function listBrowserChoices(): Promise<BrowserChoice[]> {
  const list = await loadBrowsers()
  return list.map(({ id, name, isDefault }) => ({ id, name, isDefault }))
}

/** 把直链填进注册命令模板；模板里没有占位符就追加到参数末尾 */
function buildLaunchArgs(args: string[], url: string): string[] {
  let replaced = false
  const out = args.map((arg) => {
    if (!/%1|%l/i.test(arg)) return arg
    replaced = true
    return arg.replace(/%1|%l/gi, () => url)
  })
  if (!replaced) out.push(url)
  return out
}
/**
 * 已提示过的版本与日期（2026-11-19 起按天去重）。
 * 原来只记版本、一个版本永远只提示一次：toast 被专注助手拦掉或人不在电脑前，
 * 这个版本就再也不会提示。现在同一版本每天最多一次，跨天仍未更新会再提示。
 */
const NOTIFY_STATE_FILE = 'update-notified.json'

let state: UpdateState = { stage: 'idle', current: '0.0.0' }
let checking = false
let firstCheckTimer: NodeJS.Timeout | null = null
let intervalTimer: NodeJS.Timeout | null = null
let retryTimer: NodeJS.Timeout | null = null
let resumeTimer: NodeJS.Timeout | null = null
/** 已排过的重试次数（对应 RETRY_DELAYS_MS 下标） */
let retryIndex = 0
/** 系统通知必须留引用，否则会被 GC 提前回收导致 click 收不到 */
let updateNotification: Notification | null = null
/** 当前下载的取消令牌；暂停/取消都靠它打断 electron-updater */
let activeToken: CancellationToken | null = null
/** 用户主动打断下载时记录意图，区分「暂停」和「取消」的收尾状态 */
let cancelMode: 'pause' | 'cancel' | null = null

/**
 * 当前更新阶段（只读，供「空间」页清理前判断）。
 * 下载中 / 已暂停 / 已下好等安装这三种状态下，绝对不能删更新缓存目录，
 * 否则会把正在写的临时文件或等着安装的安装包一起删掉。
 */
export function getUpdateStage(): UpdateState['stage'] {
  return state.stage
}

/**
 * electron-updater 的下载临时目录。
 * 路径规则见其 AppAdapter.getAppCacheDir：Windows 是 %LOCALAPPDATA%\<app.name>-updater，
 * 半截文件在 pending\temp-*.exe；取消时 electron-updater 只清理最终文件、不清临时文件，
 * 所以这里自己删，保证用户说的「取消之后没有残留」。
 * 断点续传的半截文件在 resume\（由 resumableDownload 维护，暂停时保留、取消时清掉）。
 */
function pendingDownloadDir(): string {
  return join(getUpdateCacheDir(), 'pending')
}

function clearPendingDownload(): void {
  try {
    rmSync(pendingDownloadDir(), { recursive: true, force: true })
    startupLog('update: pending download cleared')
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    startupLog(`update: clear pending failed ${raw}`)
  }
}

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function readNotifyMark(): { version: string; date: string } {
  try {
    const raw = JSON.parse(readFileSync(join(app.getPath('userData'), NOTIFY_STATE_FILE), 'utf8'))
    return {
      version: typeof raw?.version === 'string' ? raw.version : '',
      date: typeof raw?.date === 'string' ? raw.date : ''
    }
  } catch {
    return { version: '', date: '' }
  }
}

/** 今天是否已经为这个版本提示过 */
function notifiedToday(version: string): boolean {
  const mark = readNotifyMark()
  return mark.version === version && mark.date === todayKey()
}

function markNotified(version: string): void {
  try {
    writeFileSync(
      join(app.getPath('userData'), NOTIFY_STATE_FILE),
      JSON.stringify({ version, date: todayKey() }),
      'utf8'
    )
  } catch {
    /* 写不了就下次再提示，不影响更新本身 */
  }
}

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:state', state)
  }
}

function setState(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch, current: app.getVersion() }
  broadcast()
}

/** 把 electron-updater 的英文错误归成一句能看懂的话，原文留在 detail 里排查用 */
/**
 * checkForUpdates 自身没有超时：没开加速器时 GitHub 的 TCP 连接会被黑洞吞掉，
 * 状态会永远停在「检查中…」（2026-11-19 用户实测截图）。25 秒没结果就按失败处理。
 */
const CHECK_TIMEOUT_MS = 25_000

function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function describeError(raw: string): string {
  if (/net::|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|timed? ?out/i.test(raw)) {
    return '连不上 GitHub，检查网络后重试'
  }
  if (/404|Cannot find latest\.yml|latest\.yml not found/i.test(raw)) {
    return '发布页缺少更新信息（latest.yml），需要重新发版'
  }
  if (/sha512|checksum/i.test(raw)) {
    return '下载校验失败，请重试'
  }
  return '检查更新失败'
}

function fail(e: unknown): void {
  const raw = e instanceof Error ? e.message : String(e)
  startupLog(`update: error ${raw}`)
  setState({ stage: 'error', message: describeError(raw), detail: raw, checkedAt: Date.now() })
}

function clearRetryTimer(): void {
  if (retryTimer !== null) clearTimeout(retryTimer)
  retryTimer = null
}

/** 检查成功后清零，重新开始记失败次数 */
function resetRetry(): void {
  clearRetryTimer()
  retryIndex = 0
}

/** 失败后按 10 分钟 → 30 分钟重试；两次用完就交给 4 小时周期 */
function scheduleRetry(): void {
  if (retryTimer !== null || retryIndex >= RETRY_DELAYS_MS.length) return
  const delay = RETRY_DELAYS_MS[retryIndex]
  retryIndex += 1
  startupLog(`update: retry in ${Math.round(delay / 60000)} min`)
  retryTimer = setTimeout(() => {
    retryTimer = null
    void check()
  }, delay)
}

/** 通知渲染层弹岛内横幅（收起态）；设置窗口也收得到，但它没有对应处理，忽略即可 */
function announceAvailable(version: string): void {
  const wins = BrowserWindow.getAllWindows()
  startupLog(`update: announce ${version} to ${wins.length} window(s)`)
  for (const win of wins) {
    if (!win.isDestroyed()) win.webContents.send('update:announce', version)
  }
}

/**
 * 发现新版本时提示：岛内横幅 + 系统通知。
 * 同一版本每天最多提示一次（记在 userData\update-notified.json 的 version + date），
 * 跨天仍未更新会再提示；系统通知不支持时横幅仍然弹。
 */
function notifyAvailable(version: string): void {
  if (notifiedToday(version)) {
    startupLog(`update: already notified ${version} today, skip`)
    return
  }
  markNotified(version)
  announceAvailable(version)
  if (!Notification.isSupported()) return
  updateNotification = new Notification({
    title: `灵动岛 ${version} 可以更新`,
    body: '点这里打开设置，确认后下载',
    silent: true
  })
  updateNotification.on('click', () => openSettings('general'))
  updateNotification.show()
}

async function check(): Promise<void> {
  if (!app.isPackaged) {
    setState({ stage: 'unsupported', message: '开发版不检查更新，安装版才会自动检查' })
    return
  }
  if (
    checking ||
    state.stage === 'downloading' ||
    state.stage === 'paused' ||
    state.stage === 'ready'
  ) {
    return
  }
  // 没网就直接跳过，不写「检查失败」——用户 2026-11-18 要求连不上时安静；
  // 也不排重试，等下一个 4 小时周期或唤醒补查。
  if (!net.isOnline()) {
    startupLog('update: offline, skip check')
    if (state.stage !== 'none') setState({ stage: 'error', message: '当前没有网络，未检查更新' })
    return
  }
  checking = true
  setState({ stage: 'checking', message: undefined })
  try {
    // 消息里带 ETIMEDOUT，走 describeError 的「连不上 GitHub」文案
    await withTimeout(autoUpdater.checkForUpdates(), CHECK_TIMEOUT_MS, 'ETIMEDOUT: 检查更新超过 25 秒无响应')
    resetRetry()
  } catch (e) {
    fail(e)
    scheduleRetry()
  } finally {
    checking = false
  }
}

async function download(): Promise<void> {
  if (state.stage !== 'available' && state.stage !== 'error' && state.stage !== 'paused') return
  // 上一笔下载还在收尾（刚点过取消/暂停）：electron-updater 的 downloadPromise 未清空前
  // 再调 downloadUpdate 会复用旧 Promise，直接忽略这次点击
  if (activeToken !== null) {
    startupLog('update: previous download still stopping, ignore')
    return
  }
  if (!state.version) return
  const version = state.version
  const token = new CancellationToken()
  activeToken = token
  cancelMode = null
  /*
   * 始终走全量 + 可续传下载（SPEC-update-resume-download）：
   * 差分下载要拉两份 .blockmap 且绕开续传器，加速器/国内网络下更容易失败后从 0 重来。
   * 已有完整缓存时仍由 electron-updater 直接复用，不会重复下载。
   */
  autoUpdater.disableDifferentialDownload = true
  setDownloadTargetVersion(version)
  const startPercent = readResumePercent(version)
  startupLog(
    `update: download ${version} (full, resumable${startPercent > 0 ? `, resume at ${startPercent}%` : ''})`
  )
  setState({ stage: 'downloading', percent: startPercent, message: undefined })
  try {
    await autoUpdater.downloadUpdate(token)
  } catch (e) {
    // 取消不会派发 error 事件，只在 downloadUpdate 的 Promise 上以 CancellationError 结束
    if (token.cancelled) {
      if (cancelMode === 'pause') {
        startupLog(`update: download paused at ${state.percent ?? 0}%, resume data kept`)
        clearPendingDownload()
        setState({ stage: 'paused', version, message: '已暂停，继续会接着下载' })
      } else if (cancelMode === 'cancel') {
        startupLog('update: download cancelled by user')
        clearPendingDownload()
        clearResumeDownload()
        setState({ stage: 'available', version, percent: undefined, message: undefined })
      } else {
        // 非用户操作（如退出前清理）打断：回到可下载状态，断点留着下次接着下
        clearPendingDownload()
        setState({ stage: 'available', version, percent: undefined, message: undefined })
      }
      return
    }
    // 失败时保留 resume 断点，点「重试」会从已下载部分续传
    fail(e)
    clearPendingDownload()
  } finally {
    if (activeToken === token) activeToken = null
    cancelMode = null
  }
}

/** 暂停下载：只中断当前传输并保留断点，状态停在 paused，继续时从断点续传 */
function pauseDownload(): void {
  if (state.stage !== 'downloading' || activeToken === null || cancelMode !== null) return
  cancelMode = 'pause'
  activeToken.cancel()
}

/**
 * 取消下载：回到「发现新版本、可下载」状态，不留半截文件。
 * 下载中只发取消信号，状态等 download() 的 catch 收尾后统一落回 available——
 * 提前放回 available 会让用户能立刻再点下载，撞上尚未结束的旧任务。
 */
function cancelDownload(): void {
  if (state.stage !== 'downloading' && state.stage !== 'paused') return
  if (cancelMode === 'cancel') return
  const version = state.version
  if (state.stage === 'paused' || activeToken === null) {
    clearPendingDownload()
    clearResumeDownload()
    setState({ stage: 'available', version, percent: undefined, message: undefined })
    startupLog('update: download cancelled from paused')
    return
  }
  cancelMode = 'cancel'
  startupLog('update: cancelling download')
  activeToken.cancel()
}

/**
 * 直接下载：用浏览器打开发布资产，绕开应用内下载慢的问题。
 * 传了 browserId 就用指定浏览器，否则走系统默认浏览器（SPEC-pick-download-browser）。
 */
async function openDownload(browserId?: string): Promise<boolean> {
  const version = state.version
  const url = version ? ASSET_URL(version) : RELEASE_PAGE
  if (!browserId) {
    // e2e：主按钮（系统默认浏览器）也不真的打开浏览器
    if (process.env.ISLAND_FAKE_BROWSER_LAUNCH) {
      startupLog(`update: fake launch default ${url}`)
      return true
    }
    try {
      await shell.openExternal(url)
      startupLog(`update: open download ${version || 'release page'} (system default)`)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  const hit = (await loadBrowsers()).find((b) => b.id === browserId)
  if (!hit) {
    startupLog(`update: browser not found, use system default (${browserId})`)
    try {
      await shell.openExternal(url)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  const args = buildLaunchArgs(hit.args, url)
  // e2e：只记录要启动的命令，不真的弹出浏览器（避免测试时下载安装包）
  if (process.env.ISLAND_FAKE_BROWSER_LAUNCH) {
    startupLog(`update: fake launch ${hit.exe} ${args.join(' ')}`)
    return true
  }
  try {
    const started = await new Promise<boolean>((resolve) => {
      const child = spawn(hit.exe, args, { detached: true, stdio: 'ignore', windowsHide: true })
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
      child.once('error', (e) => {
        startupLog(`update: launch browser failed ${e.message}`)
        resolve(false)
      })
    })
    if (!started) {
      // 浏览器突然被卸载/路径失效时退回系统默认，至少能下载
      await shell.openExternal(url)
      return true
    }
    startupLog(`update: open download ${version || 'release page'} with ${hit.name}`)
    return true
  } catch (e) {
    fail(e)
    return false
  }
}

function install(): void {
  if (state.stage !== 'ready') return
  startupLog(`update: quitAndInstall ${state.version ?? ''}`)
  // 第一个 true = 静默安装（NSIS 带 /S），第二个 true = 装完自动拉起。
  // 数据在 %APPDATA%\lingdong-island，覆盖安装不动它。
  setImmediate(() => autoUpdater.quitAndInstall(true, true))
}

function attachEvents(): void {
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    startupLog(`update: available ${info.version}`)
    resetRetry()
    setState({
      stage: 'available',
      version: info.version,
      percent: undefined,
      checkedAt: Date.now(),
      message: undefined
    })
    notifyAvailable(info.version)
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    startupLog(`update: none (latest ${info.version})`)
    resetRetry()
    setState({
      stage: 'none',
      version: undefined,
      percent: undefined,
      checkedAt: Date.now(),
      message: undefined
    })
  })

  autoUpdater.on('download-progress', (p: ProgressInfo) => {
    // 用户已点暂停/取消、收尾还没完成时，迟到的进度包不能把状态翻回 downloading
    if (cancelMode !== null) return
    const percent = Math.max(0, Math.min(100, Math.round(p.percent)))
    // 每 1% 才广播一次，避免高频 IPC 让设置页掉帧
    if (state.stage === 'downloading' && state.percent === percent) return
    setState({ stage: 'downloading', percent })
  })

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    startupLog(`update: downloaded ${info.version}`)
    setState({ stage: 'ready', version: info.version, percent: 100, message: undefined })
  })

  autoUpdater.on('error', (e: Error) => {
    fail(e)
  })
}

/** 注册 IPC 与定时检查，必须在 app.whenReady 后调用 */
export function setupUpdater(): void {
  state = { stage: 'idle', current: app.getVersion() }

  ipcMain.handle('update:get-state', (): UpdateState => state)
  ipcMain.handle('update:check', async (): Promise<UpdateState> => {
    await check()
    return state
  })
  ipcMain.handle('update:download', async (): Promise<UpdateState> => {
    await download()
    return state
  })
  ipcMain.handle('update:pause', (): UpdateState => {
    pauseDownload()
    return state
  })
  ipcMain.handle('update:cancel', (): UpdateState => {
    cancelDownload()
    return state
  })
  ipcMain.handle('update:list-browsers', async (): Promise<BrowserChoice[]> => await listBrowserChoices())
  ipcMain.handle('update:open-download', async (_e, browserId?: unknown): Promise<boolean> => {
    return await openDownload(typeof browserId === 'string' && browserId ? browserId : undefined)
  })
  ipcMain.handle('update:install', (): boolean => {
    install()
    return true
  })
  ipcMain.handle('update:open-page', async (): Promise<boolean> => {
    try {
      await shell.openExternal(RELEASE_PAGE)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  })

  if (FAKE_UPDATE) {
    setState({ ...FAKE_UPDATE })
    startupLog(`update: fake state ${FAKE_UPDATE.stage} ${FAKE_UPDATE.version ?? ''}`)
    return
  }

  if (!app.isPackaged) {
    startupLog('update: dev mode, checks disabled')
    setState({ stage: 'unsupported', message: '开发版不检查更新，安装版才会自动检查' })
    return
  }

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = {
    info: (...args: unknown[]) => startupLog(`[updater] ${args.join(' ')}`),
    warn: (...args: unknown[]) => startupLog(`[updater] warn ${args.join(' ')}`),
    error: (...args: unknown[]) => startupLog(`[updater] error ${args.join(' ')}`),
    debug: (...args: unknown[]) => startupLog(`[updater] debug ${args.join(' ')}`)
  }

  // 换成支持 Range 断点续传的下载器（SPEC-update-resume-download）；
  // 失败时退回 electron-updater 自带实现只会从 0 重下，所以这里必须有。
  const internal = autoUpdater as unknown as {
    httpExecutor?: { download?: typeof resumableDownload }
  }
  if (internal.httpExecutor) {
    internal.httpExecutor.download = resumableDownload
    startupLog('update: resumable downloader installed')
  } else {
    startupLog('update: httpExecutor unavailable, built-in downloader will be used')
  }

  attachEvents()
  startupLog(`update: armed, version ${app.getVersion()}`)
  // 启动查一次 + 每 4 小时一次（2026-11-19 用户定）。
  // 岛通常长期不重启，只在启动查一次会让新版本永远发现不了。
  firstCheckTimer = setTimeout(() => {
    void check()
  }, FIRST_CHECK_DELAY_MS)
  intervalTimer = setInterval(() => {
    void check()
  }, CHECK_INTERVAL_MS)
  startupLog(`update: periodic check every ${CHECK_INTERVAL_MS / 3600000} h`)
  // 笔记本合盖睡眠不会重启进程，唤醒后补查一次，避免「睡了一周回来还是旧版本」。
  powerMonitor.on('resume', () => {
    if (resumeTimer) clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      startupLog('update: check after resume')
      void check()
    }, RESUME_CHECK_DELAY_MS)
  })

  app.on('before-quit', () => {
    if (firstCheckTimer) clearTimeout(firstCheckTimer)
    if (intervalTimer) clearInterval(intervalTimer)
    if (resumeTimer) clearTimeout(resumeTimer)
    clearRetryTimer()
    firstCheckTimer = null
    intervalTimer = null
    resumeTimer = null
  })
}
