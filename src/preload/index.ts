import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppInfo, AvoidMode, BrowserChoice, CleanupItemDef, CleanupItemScan, CleanupRunResult, CleanupScope, CleanupTargetId, ClearInk, ClockFormat, FocusDuration, FocusReminderKind, FocusState, IslandTheme, LyricQuery, LyricResult, MusicCommand, MusicState, NeteaseCdpMode, PetMode, PetOutMode, PetSkinId, PetWindowPos, WaterInterval, AdminCleanupId, AdminCleanupRunResult, AdminCleanupScanResult, ResidueBackup, ResidueCleanResult, ResidueScanResult, ScheduleRepeat, SettingsSection, ShortcutKey, ShortcutMap, ShelfItem, ShelfOpenResult, ShelfRevealResult, SoftwareResidueScanResult, ResidueCleanupRunResult, ResidueUndoResult, ResidueCleanupBackup, ResidueDiscardBackupResult, Note, Todo, UpdateState, WidgetSizes } from '../shared/types'

export type { Note, Todo, ShelfItem, ShelfOpenResult, ShelfRevealResult, SettingsSection, ShortcutKey, ShortcutMap, AppInfo, MusicState, MusicCommand, LyricQuery, LyricResult, UpdateState, BrowserChoice, CleanupItemDef, CleanupItemScan, CleanupRunResult, CleanupScope, CleanupTargetId, ResidueScanResult, ResidueCleanResult, ResidueBackup, SoftwareResidueScanResult, ResidueCleanupRunResult, ResidueUndoResult, ResidueCleanupBackup, ResidueDiscardBackupResult, AdminCleanupScanResult, AdminCleanupRunResult, AdminCleanupId, FocusState }

/** Wi-Fi / 网线状态（收起态 US-005，与主进程 statusStore 保持一致） */
export interface WifiSnapshot {
  connected: boolean
  online: boolean
  name: string | null
  /** 连接方式：'wifi' 无线 / 'ethernet' 网线 */
  kind: 'wifi' | 'ethernet'
}

/** 收起态状态栏的数据快照（与主进程 statusStore 保持一致） */
export interface StatusSnapshot {
  battery: number | null
  charging: boolean
  /** Wi-Fi 状态；读不到时为 null（UI 不显示图标） */
  wifi: WifiSnapshot | null
}

/** 通知页数据（与主进程 notifyStore 保持一致） */
export interface NotifyItem {
  id: number
  order: number
  /** 原始应用短名：免打扰匹配与打开来源用，不直接展示 */
  app: string
  /** 展示用可读应用名（「未知应用」兜底） */
  appLabel: string
  /** 应用图标 PNG 绝对路径（file:// 显示）；解析失败为 null（UI 退回应用名文字徽标） */
  icon: string | null
  title: string
  body: string
  arrival: number
  /** toast 的 launch 深链（点击直达来源界面）；无属性为 null */
  launch: string | null
}

export interface NotifyListResult {
  items: NotifyItem[]
  unread: number
  /** 通知总开关是否打开（false 时 items 恒为空、未读为 0、不弹横幅） */
  enabled: boolean
  /**
   * 已读水位：`item.order > lastOrder` 即未读。
   * 渲染层用它给未读条目画蓝点（美化-04），只读，不改语义。
   */
  lastOrder: number
}

/** 拖放落盘后的回调登记表（跨闭包广播，不走 ipcRenderer 事件——emit/on 参数语义容易踩坑） */
const shelfAddedCbs: ((list: ShelfItem[]) => void)[] = []

const api = {
  /**
   * 请求主进程把窗口切到展开/收起尺寸。
   * `instant` = 不做 220ms 补间，直接 setBounds。歌词条模式专用：歌词条比展开态更宽，
   * 开合时宽度是变窄，旧的入场插值只处理「宽高都变大」，会裁掉岛（2026-11-28 用户实测抖动）。
   */
  setExpanded(value: boolean, instant = false): void {
    ipcRenderer.send('island:set-expanded', value, instant)
  },
  /**
   * 收起态内容宽度上报（主进程按它定窗口宽，clamp 134~290）。
   * `lyric` = 当前是否处于歌词条模式：歌词条固定 400 视觉 px，
   * 比普通胶囊宽，主进程按这个标记把上限放宽到 420。
   */
  setCollapsedWidth(px: number, lyric = false): void {
    ipcRenderer.send('island:set-collapsed-width', px, lyric)
  },
  /** 展开态内容尺寸上报（主进程 clamp 到 255~540 × 113~315 后定窗口大小）。
   *  返回主进程实际采用的尺寸：切页时渲染层等这个回执再显示新页（SPEC-switch-size-sync）。 */
  setExpandedSize(w: number, h: number): Promise<{ width: number; height: number }> {
    return ipcRenderer.invoke('island:set-expanded-size', w, h)
  },
  /**
   * 展开态尺寸上报 + 让窗口用 ms 毫秒补间跟过去（2026-11-28 词面板开合 / 歌词页回网格）。
   * 与 setExpandedSize 的区别只在于窗口不是一次跳变：透明窗口一次大跳变会有一帧旧画面
   * 留在左上角（用户录屏里的「两个岛」），小步补间不会。
   */
  morphExpandedSize(w: number, h: number, ms: number): Promise<{ width: number; height: number }> {
    return ipcRenderer.invoke('island:set-expanded-size-animated', w, h, ms)
  },
  /** 文件拖悬停在窗口上（收起态时让主进程放大窗口） */
  dragHover(): void {
    ipcRenderer.send('island:drag-hover')
  },
  /**
   * 岛背后的桌面底图（SPEC-island-themes 第二轮，真透视）。
   * 主进程抓岛所在那块屏幕、裁成岛的大小，返回 data URL；抓不到时返回 null。
   * 图只在内存里用，不落盘。渲染层按主题/可见性决定要不要拉、多久拉一次。
   */
  islandBackdrop(): Promise<string | null> {
    return ipcRenderer.invoke('island:backdrop')
  },
  /**
   * 持续抓屏流用（SPEC-backdrop-live-stream）：岛所在屏的 source id 与坐标换算。
   * 建流/换屏时调一次即可，不要逐帧调（内部要等 desktopCapturer）。
   */
  captureSource(): Promise<{
    sourceId: string
    displayId: string
    scaleFactor: number
    displayBounds: { x: number; y: number; width: number; height: number }
    bounds: { x: number; y: number; width: number; height: number }
  } | null> {
    return ipcRenderer.invoke('island:capture-source')
  },
  /** 窗口失焦（点了桌面或其他程序）——渲染层借此自动收回 */
  onWindowBlur(cb: () => void): void {
    ipcRenderer.on('island:window-blur', cb)
  },
  /**
   * 岛内右键弹出的原生菜单已关闭（SPEC-app-menu-collapse）。
   * 菜单打开期间窗口会失焦、光标也会离开岛，渲染层据此暂缓收起；关闭后再按光标位置决定。
   */
  onAppMenuClosed(cb: () => void): void {
    ipcRenderer.on('island:app-menu-closed', cb)
  },
  /** 打开设置窗口并落在指定分区（'general' | 'pages' | 'focus'） */
  openSettings(section: SettingsSection = 'general'): void {
    void ipcRenderer.invoke('settings:open', section)
  },
  /** 关闭设置窗口（设置窗口标题栏的 × 调它，而不是 window.close()） */
  closeSettings(): void {
    ipcRenderer.send('settings:close')
  },
  /** 最小化设置窗口 */
  minimizeSettings(): void {
    ipcRenderer.send('settings:minimize')
  },
  /** 最大化 / 还原设置窗口 */
  toggleMaximizeSettings(): void {
    ipcRenderer.send('settings:toggle-maximize')
  },
  /** 设置窗口当前是否最大化（标题栏初始化图标用） */
  settingsMaximized(): Promise<boolean> {
    return ipcRenderer.invoke('settings:is-maximized')
  },
  /** 主进程通知最大化状态变化（最大化 / 还原）。返回取消订阅函数 */
  onSettingsMaximized(cb: (value: boolean) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, value: boolean): void => cb(value)
    ipcRenderer.on('settings:maximized', h)
    return () => {
      ipcRenderer.removeListener('settings:maximized', h)
    }
  },
  /** 设置窗口：主进程要求切分区（菜单「设置…」/「页面管理…」直达）。返回取消订阅函数 */
  onSettingsSection(cb: (s: SettingsSection) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, s: SettingsSection): void => cb(s)
    ipcRenderer.on('settings:section', h)
    return () => {
      ipcRenderer.removeListener('settings:section', h)
    }
  },
  /** 偏好被任何窗口改动后广播（SPEC-settings-shell）：岛与设置窗口互相同步 */
  onPrefsChanged(cb: (p: PrefsShape) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, p: PrefsShape): void => cb(p)
    ipcRenderer.on('prefs:changed', h)
    return () => {
      ipcRenderer.removeListener('prefs:changed', h)
    }
  },
  /** 设置窗口「常规」页：版本号 + 用户数据目录 */
  appInfo(): Promise<AppInfo> {
    return ipcRenderer.invoke('settings:app-info')
  },
  /** 用资源管理器打开用户数据目录（%APPDATA%\lingdong-island） */
  openUserData(): Promise<boolean> {
    return ipcRenderer.invoke('settings:open-user-data')
  },
  /** 「关于」页：用系统浏览器打开仓库地址（地址固定在主进程） */
  openGithub(): Promise<boolean> {
    return ipcRenderer.invoke('settings:open-github')
  },
  /**
   * 「空间」页（SPEC-space-cleanup / SPEC-space-system-junk）：取某一组的清理项定义。
   * scope='app' 是灵动岛自己的缓存，'system' 是系统垃圾。只读，不含大小。
   */
  cleanupItems(scope: CleanupScope): Promise<CleanupItemDef[]> {
    return ipcRenderer.invoke('cleanup:items', scope)
  },
  /**
   * 扫描某一项的占用。逐项调用，页面可以先把快的项显示出来，
   * 慢的（比如很大的 %TEMP%）单独显示「计算中…」。只读，不改任何文件。
   */
  cleanupScanItem(scope: CleanupScope, id: CleanupTargetId): Promise<CleanupItemScan> {
    return ipcRenderer.invoke('cleanup:scan-item', scope, id)
  },
  /**
   * 「空间」页：清理某一组里选中的项目。
   * 只传分组和 id，路径由主进程按白名单决定，渲染层无法指定任意路径。
   */
  cleanupRun(scope: CleanupScope, ids: CleanupTargetId[]): Promise<CleanupRunResult> {
    return ipcRenderer.invoke('cleanup:run', scope, ids)
  },
  /**
   * 「空间」页·软件残留（SPEC-space-software-residue）：扫描服务、驱动、计划任务、
   * 运行中进程与无主目录。只读，不停止、不删除任何东西。
   */
  softwareResidueScan(): Promise<SoftwareResidueScanResult> {
    return ipcRenderer.invoke('software-residue:scan')
  },
  /** 清理选中的残留（只支持确定级服务/计划任务/空目录，SPEC-space-residue-cleanup） */
  softwareResidueCleanup(ids: string[]): Promise<ResidueCleanupRunResult> {
    return ipcRenderer.invoke('software-residue:cleanup', ids)
  },
  /** 软件残留的备份批次列表（时间倒序，SPEC-space-residue-merge） */
  softwareResidueBackups(): Promise<ResidueCleanupBackup[]> {
    return ipcRenderer.invoke('software-residue:backups')
  },
  /** 按批次撤销：重新登记服务/计划任务、重建空目录 */
  softwareResidueUndo(id: string): Promise<ResidueUndoResult> {
    return ipcRenderer.invoke('software-residue:undo', id)
  },
  /** 永久删除一批备份（不可恢复） */
  softwareResidueDiscardBackup(id: string): Promise<ResidueDiscardBackupResult> {
    return ipcRenderer.invoke('software-residue:discard', id)
  },
  /** 「空间」页·卸载残留（SPEC-space-residue）：扫描当前用户的失效卸载项与死快捷方式，只读 */
  residueScan(): Promise<ResidueScanResult> {
    return ipcRenderer.invoke('residue:scan')
  },
  /** 清理选中的残留：先备份再删，返回新的扫描结果与备份批次号 */
  residueClean(ids: string[]): Promise<ResidueCleanResult> {
    return ipcRenderer.invoke('residue:clean', ids)
  },
  /** 备份批次列表（时间倒序） */
  residueBackups(): Promise<ResidueBackup[]> {
    return ipcRenderer.invoke('residue:backups')
  },
  /** 撤销某一批备份：文件搬回原位、注册表导回 */
  residueUndo(id: string): Promise<{ ok: boolean; warnings: string[]; backups: ResidueBackup[] }> {
    return ipcRenderer.invoke('residue:undo', id)
  },
  /** 永久删除某一批备份（不可恢复） */
  residueDiscardBackup(
    id: string
  ): Promise<{ ok: boolean; warnings: string[]; backups: ResidueBackup[] }> {
    return ipcRenderer.invoke('residue:discard', id)
  },
  /** 「空间」页·系统清理（需要管理员）：只读扫描，不提权 */
  adminCleanupScan(): Promise<AdminCleanupScanResult> {
    return ipcRenderer.invoke('adminclean:scan')
  },
  /** 清理选中的系统项目：会弹一次 UAC，用户拒绝时 canceled=true 且什么都没删 */
  adminCleanupRun(ids: AdminCleanupId[]): Promise<AdminCleanupRunResult> {
    return ipcRenderer.invoke('adminclean:run', ids)
  },
  /** 自动更新（SPEC-auto-update）：当前状态快照 */
  updateGetState(): Promise<UpdateState> {
    return ipcRenderer.invoke('update:get-state')
  },
  /** 手动检查一次更新；返回检查后的状态 */
  updateCheck(): Promise<UpdateState> {
    return ipcRenderer.invoke('update:check')
  },
  /** 用户确认后下载新版本；返回状态（进度走 onUpdateState 广播） */
  updateDownload(): Promise<UpdateState> {
    return ipcRenderer.invoke('update:download')
  },
  /** 暂停下载（保留已下载部分，继续会从断点续传） */
  updatePause(): Promise<UpdateState> {
    return ipcRenderer.invoke('update:pause')
  },
  /** 取消下载并清理残留，回到「可下载」状态 */
  updateCancel(): Promise<UpdateState> {
    return ipcRenderer.invoke('update:cancel')
  },
  /** 列出可用于下载的浏览器（SPEC-pick-download-browser） */
  updateBrowsers(): Promise<BrowserChoice[]> {
    return ipcRenderer.invoke('update:list-browsers')
  },
  /** 用指定浏览器打开安装包直链；不传 browserId 时走系统默认浏览器 */
  updateOpenDownload(browserId?: string): Promise<boolean> {
    return ipcRenderer.invoke('update:open-download', browserId)
  },
  /** 退出并静默安装已下载的版本 */
  updateInstall(): Promise<boolean> {
    return ipcRenderer.invoke('update:install')
  },
  /** 降级出口：打开发布页让用户自己下载 */
  updateOpenPage(): Promise<boolean> {
    return ipcRenderer.invoke('update:open-page')
  },
  /** 更新状态变化广播（检查/下载/安装各阶段）。返回取消订阅函数 */
  onUpdateState(cb: (s: UpdateState) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, s: UpdateState): void => cb(s)
    ipcRenderer.on('update:state', h)
    return () => {
      ipcRenderer.removeListener('update:state', h)
    }
  },
  /** 主进程决定「现在该提示一次新版本」时广播（同版本每天最多一次）。返回取消订阅函数 */
  onUpdateAnnounce(cb: (version: string) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, version: string): void => cb(version)
    ipcRenderer.on('update:announce', h)
    return () => {
      ipcRenderer.removeListener('update:announce', h)
    }
  },
  /** 诊断日志（US-036 探针）：渲染层把收起判定写进 userData/collapse-log.txt */
  logDiag(line: string): void {
    ipcRenderer.send('island:log-diag', line)
  },
  /**
   * 弹出应用菜单（US-034）：岛内右键时调用，主进程在光标处弹原生菜单，
   * 里面的「退出灵动岛」是真正的进程退出。
   */
  showAppMenu(): void {
    ipcRenderer.send('app:show-menu')
  },
  /** 直接退出应用（供 e2e 验证退出链路；界面上的退出走菜单） */
  quitApp(): void {
    ipcRenderer.send('app:quit')
  },
  /**
   * 数据导出（US-029、SPEC-data-backup-notes）：弹主进程原生「另存为」，
   * 把待办+日程+便签写成 JSON（version 2）。
   * 入口在设置窗口「常规 → 导出数据」（2026-11-11 起；原右键/托盘菜单项已删）。
   * 返回结果供渲染层显示与 e2e 断言用。
   */
  exportData(): Promise<ExportResult> {
    return ipcRenderer.invoke('app:export-data')
  },
  /**
   * 数据导入（SPEC-data-import）：弹主进程原生「打开」，把备份 JSON 合并回本机。
   * 只合并不覆盖；返回新增与跳过的条数供设置窗口显示。
   */
  importData(): Promise<ImportResult> {
    return ipcRenderer.invoke('app:import-data')
  },
  /**
   * 导入完成后主进程广播（SPEC-data-import）：岛收到要重算统计并让面板重拉列表。
   * 返回取消订阅函数。
   */
  onDataImported(cb: () => void): () => void {
    const h = (): void => cb()
    ipcRenderer.on('data:imported', h)
    return () => {
      ipcRenderer.removeListener('data:imported', h)
    }
  },
  /* ---------- 全局快速记一条（SPEC-quick-capture） ---------- */
  /** 打开快速记一条小窗（主进程快捷键走同一条路径；e2e 也用它） */
  quickCaptureOpen(): Promise<boolean> {
    return ipcRenderer.invoke('quick:open')
  },
  /** 把内容存为今天的日程；空串返回 false、不保存 */
  quickCaptureSave(text: string): Promise<boolean> {
    return ipcRenderer.invoke('quick:save', text)
  },
  /** 收起小窗（Esc 用） */
  quickCaptureHide(): void {
    ipcRenderer.send('quick:hide')
  },
  /** 小窗每次被呼出时主进程发一次：清空输入并聚焦 */
  onQuickCaptureReset(cb: () => void): () => void {
    const h = (): void => cb()
    ipcRenderer.on('quick:reset', h)
    return () => {
      ipcRenderer.removeListener('quick:reset', h)
    }
  },
  /** 界面偏好（US-032）：读 / 写。存 userData/prefs.json（localStorage 跨重启会丢，不用它） */
  prefsGet(): Promise<PrefsShape> {
    return ipcRenderer.invoke('prefs:get')
  },
  prefsSet(payload: PrefsShape): Promise<PrefsShape> {
    return ipcRenderer.invoke('prefs:set', payload)
  },
  /**
   * 修改某个组件的全局快捷键（SPEC-page-shortcuts）：主进程先尝试注册，成功才落盘并广播；
   * accelerator=null 表示清除（回到组件默认，随手记回到 Control+Alt+N）。
   * 失败时返回旧组合，界面据此提示「被占用 / 已分配给别的组件」。
   */
  setShortcut(key: ShortcutKey, accelerator: string | null): Promise<ShortcutResult> {
    return ipcRenderer.invoke('island:set-shortcut', key, accelerator)
  },
  /** 专注 / 喝水状态（SPEC-focus-water）：设置页打开时拉一次，之后靠 onFocusChanged 更新 */
  focusGetState(): Promise<FocusState> {
    return ipcRenderer.invoke('focus:get-state')
  },
  /** 开始一轮专注；minutes 只接受 25 / 45 / 60，非法值主进程原样返回当前状态 */
  focusStart(minutes: FocusDuration): Promise<FocusState> {
    return ipcRenderer.invoke('focus:start', minutes)
  },
  focusPause(): Promise<FocusState> {
    return ipcRenderer.invoke('focus:pause')
  },
  focusResume(): Promise<FocusState> {
    return ipcRenderer.invoke('focus:resume')
  },
  focusCancel(): Promise<FocusState> {
    return ipcRenderer.invoke('focus:cancel')
  },
  /** 喝了一杯：今天杯数 +1，并把下次喝水提醒重新计时 */
  focusDrink(): Promise<FocusState> {
    return ipcRenderer.invoke('focus:drink')
  },
  /** 喝水开关与间隔；interval 只接受 30 / 45 / 60 / 90 / 120，非法值回落 60 */
  focusSetWater(enabled: boolean, interval: WaterInterval): Promise<FocusState> {
    return ipcRenderer.invoke('focus:set-water', enabled, interval)
  },
  /** 喝水行是否在列表里：false = 移除（保留杯数），true = 加回（默认开启并重新计时） */
  focusWaterSetPresent(present: boolean): Promise<FocusState> {
    return ipcRenderer.invoke('focus:water-set-present', present)
  },
  /** 其它定时提醒（SPEC-habit-reminders）：增 / 改 / 删 / 标记完成，返回最新状态 */
  focusReminderAdd(
    name: string,
    interval: WaterInterval,
    kind: FocusReminderKind = 'remind'
  ): Promise<FocusState> {
    return ipcRenderer.invoke('focus:reminder-add', name, interval, kind)
  },
  focusReminderUpdate(
    id: string,
    patch: { name?: string; intervalMin?: WaterInterval; enabled?: boolean }
  ): Promise<FocusState> {
    return ipcRenderer.invoke('focus:reminder-update', id, patch)
  },
  focusReminderRemove(id: string): Promise<FocusState> {
    return ipcRenderer.invoke('focus:reminder-remove', id)
  },
  focusReminderReset(id: string): Promise<FocusState> {
    return ipcRenderer.invoke('focus:reminder-reset', id)
  },
  /** 闹钟式提醒（SPEC-focus-alarm-alert）：点提醒窗主按钮（知道了 / 已完成） */
  focusAlertAck(id: string): Promise<FocusState> {
    return ipcRenderer.invoke('focus:alert-ack', id)
  },
  /** 闹钟式提醒（SPEC-focus-alert-restart）：点提醒窗「重新计时」 */
  focusAlertRestart(id: string): Promise<FocusState> {
    return ipcRenderer.invoke('focus:alert-restart', id)
  },
  /** 提醒窗是否允许发声：e2e 用 ISLAND_NO_FOCUS_SOUND=1 静音，生产恒为 true */
  focusSoundEnabled: process.env.ISLAND_NO_FOCUS_SOUND !== '1',
  /** 专注状态变化（每秒随倒计时推送）；返回取消订阅函数 */
  onFocusChanged(cb: (s: FocusState) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, s: FocusState): void => cb(s)
    ipcRenderer.on('focus:changed', h)
    return () => {
      ipcRenderer.removeListener('focus:changed', h)
    }
  },
  /**
   * 桌宠独立小窗口的拖动（SPEC-deskpet-out）。
   *
   * 为什么不在渲染层直接改窗口位置：渲染层没有窗口控制权（contextIsolation），
   * 而且拖动要跟光标 60fps，跨进程只发「开始/结束」两次，中间由主进程自己读光标，
   * 比每帧发一次坐标稳得多。
   */
  petDragStart(): void {
    ipcRenderer.send('pet:drag-start')
  },
  /** 松手：主进程停跟光标，并把最终位置落盘 */
  petDragEnd(): void {
    ipcRenderer.send('pet:drag-end')
  },
  /** 宠物窗口右键菜单：主进程在光标处弹原生菜单（回到岛里 / 退出） */
  petShowMenu(): void {
    ipcRenderer.send('pet:show-menu')
  },
  /**
   * 右键菜单里点了某个动作之后，主进程把它推回来播（SPEC-deskpet-action）。
   * 返回取消订阅函数。
   */
  onPetAction(cb: (a: 'laugh' | 'roll' | 'wave') => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, a: 'laugh' | 'roll' | 'wave'): void => cb(a)
    ipcRenderer.on('pet:action', h)
    return () => {
      ipcRenderer.removeListener('pet:action', h)
    }
  },
  /**
   * 自由走动方向（SPEC-deskpet-walk / SPEC-deskpet-walk-polish / SPEC-deskpet-walk-roam）：
   * 主进程在方向变化 / 走停切换时推一次，四方向 + idle（随机漫步可斜走，斜向按主导分量归到某一视图）。
   * 'idle' = 走到目标停下或没在走。返回取消订阅函数。
   */
  onPetWalk(cb: (d: 'left' | 'right' | 'up' | 'down' | 'idle') => void): () => void {
    const h = (
      _e: Electron.IpcRendererEvent,
      d: 'left' | 'right' | 'up' | 'down' | 'idle'
    ): void => cb(d)
    ipcRenderer.on('pet:walk', h)
    return () => {
      ipcRenderer.removeListener('pet:walk', h)
    }
  },
  /**
   * 音乐页（SPEC-music-page / US-031）：读当前播放快照。
   * 首次调用会懒启动主进程里的常驻 PowerShell 桥接（约 50MB），
   * 所以只在渲染层真的要显示音乐页时才调。
   */
  musicGet(): Promise<MusicState> {
    return ipcRenderer.invoke('music:get')
  },
  /**
   * 音乐控制：'toggle' 播放/暂停、'next' 下一首、'prev' 上一首，
   * 或带参数命令对象 { cmd:'seek'|'shuffle'|'repeat'|'volume', value }。返回是否已把命令发出。
   */
  musicControl(cmd: MusicCommand): Promise<boolean> {
    return ipcRenderer.invoke('music:control', cmd)
  },
  /**
   * 音源选择 / 锁定（SPEC-music-source-strategy）：传进程名锁定它，传 null 回到自动。
   * 点选即记住——主进程会把这个进程加进「已知播放器」并持久化。
   */
  musicSetSource(exe: string | null): Promise<MusicState> {
    return ipcRenderer.invoke('music:set-source', exe)
  },
  /**
   * 网易云桌面歌词开关（SPEC-music-desktop-lyric，等价于它的 Ctrl+D）。
   * 返回操作后的实际状态；没有后台控制 / 页面上找不到按钮时返回 null。
   */
  musicDesktopLyric(on: boolean): Promise<boolean | null> {
    return ipcRenderer.invoke('music:desktop-lyric', on)
  },
  /**
   * 歌词（SPEC-music-lyric）：按当前歌曲去查带时间轴的歌词。
   * 主进程先看本地缓存（`userData/lyrics/*.json`），没有才联网查 lrclib.net；
   * 查不到会返回 ok=false + 一句原因，界面照实显示，不会给出编造的歌词。
   */
  lyricGet(q: LyricQuery): Promise<LyricResult> {
    return ipcRenderer.invoke('lyric:get', q)
  },
  /** 播放状态变化推送（主进程每秒采样，字段真的变了才发）。返回取消订阅函数 */
  onMusicState(cb: (s: MusicState) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, s: MusicState): void => cb(s)
    ipcRenderer.on('music:state', h)
    return () => {
      ipcRenderer.removeListener('music:state', h)
    }
  },
  /** 待办清单：读 / 增 / 勾选切换 / 删 / 改名 / 清除已完成，全部返回最新全量列表 */
  todosList(): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:list')
  },
  todosAdd(text: string): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:add', text)
  },
  todosToggle(id: string): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:toggle', id)
  },
  todosRemove(id: string): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:remove', id)
  },
  todosRename(id: string, text: string): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:rename', { id, text })
  },
  /** 清除已完成待办（SPEC-clear-completed-todos）：只删 todos.json 里 done 的条目 */
  todosClearDone(): Promise<Todo[]> {
    return ipcRenderer.invoke('todos:clear-done')
  },
  /** 随手记（SPEC-quick-notes）：读 / 增 / 删，全部返回最新全量列表 */
  notesList(): Promise<Note[]> {
    return ipcRenderer.invoke('notes:list')
  },
  notesAdd(text: string): Promise<Note[]> {
    return ipcRenderer.invoke('notes:add', text)
  },
  notesEdit(id: string, text: string): Promise<Note[]> {
    return ipcRenderer.invoke('notes:edit', { id, text })
  },
  notesTogglePin(id: string): Promise<Note[]> {
    return ipcRenderer.invoke('notes:toggle-pin', id)
  },
  notesRemove(id: string): Promise<Note[]> {
    return ipcRenderer.invoke('notes:remove', id)
  },
  /** 收起态状态栏快照：电量、充电状态、网络（Wi-Fi / 网线） */
  statusSnapshot(): Promise<StatusSnapshot> {
    return ipcRenderer.invoke('status:snapshot')
  },
  /** 强制重读一次状态（绕过缓存）；渲染层在系统 online/offline 事件时调用 */
  statusRefresh(): Promise<StatusSnapshot> {
    return ipcRenderer.invoke('status:refresh')
  },
  /**
   * 主进程主动推送的状态快照（插拔电源、休眠恢复时推，不等 60 秒轮询）。
   * 与 statusSnapshot 同一份结构，渲染层收到直接覆盖即可。
   * 返回取消订阅函数：渲染层在 useEffect cleanup 里调用，避免重复挂载时叠加监听。
   */
  onStatusChanged(cb: (s: StatusSnapshot) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, s: StatusSnapshot): void => cb(s)
    ipcRenderer.on('island:status-changed', h)
    return () => {
      ipcRenderer.removeListener('island:status-changed', h)
    }
  },
  /** 开机自启：读状态 / 开关 */
  autostartGet(): Promise<boolean> {
    return ipcRenderer.invoke('autostart:get')
  },
  autostartSet(on: boolean): Promise<boolean> {
    return ipcRenderer.invoke('autostart:set', on)
  },
  /**
   * 自启状态被任何窗口改动后广播（SPEC-settings-shell 阻断项 B2）：
   * 岛头部胶囊和设置窗口的开关是两处独立渲染，不订阅的话改完另一边不动。
   */
  onAutostartChanged(cb: (on: boolean) => void): () => void {
    const h = (_e: Electron.IpcRendererEvent, on: boolean): void => cb(on)
    ipcRenderer.on('autostart:changed', h)
    return () => {
      ipcRenderer.removeListener('autostart:changed', h)
    }
  },
  /** 置物架：列 / 加（拖入路径数组）/ 删 / 清空 / 打开 / 显示所在文件夹 */
  shelfList(): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:list')
  },
  shelfAdd(paths: string[]): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:add', paths)
  },
  /** 批量移除（SPEC-shelf-batch）：只移出置物架，不删除磁盘文件 */
  shelfRemoveMany(ids: string[]): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:remove-many', ids)
  },
  shelfRemove(id: string): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:remove', id)
  },
  shelfClear(): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:clear')
  },
  /** 网格内拖动排序：传入新的 id 顺序，返回重排后的全量列表 */
  shelfReorder(ids: string[]): Promise<ShelfItem[]> {
    return ipcRenderer.invoke('shelf:reorder', ids)
  },
  /** 取某文件名的系统图标 PNG 绝对路径（真实文件按路径缓存，失效条目按扩展名），失败返回 null */
  shelfIcon(name: string, path: string): Promise<string | null> {
    return ipcRenderer.invoke('shelf:icon', name, path)
  },
  /**
   * 把置物架条目拖出岛（2026-11-27）。
   * HTML5 拖放只在同一渲染进程内传数据，拖到剪映/资源管理器时对端收不到文件；
   * 必须由主进程调 `webContents.startDrag` 发起一次**系统级**文件拖拽。
   *
   * 调用约束（`.tmp/dragtest` 探针实测）：
   * - 只能在 `dragstart` 里同步调用，且调用前必须 `e.preventDefault()`，
   *   否则 Chromium 自带的 HTML5 拖拽会接管，startDrag 不生效；
   * - 是 `send` 不是 `invoke`：startDrag 会阻塞到拖拽结束（实测 1.3–1.6 秒），
   *   用 invoke 会让渲染层白等一个永远用不上的 Promise。
   */
  shelfStartDrag(path: string): void {
    ipcRenderer.send('shelf:start-drag', path)
  },
  /**
   * 系统拖拽结束（主进程在 `startDrag` 返回后发出）。
   * 渲染层用它复位「正在拖置物架条目」的标记——没有这个信号，拖到岛外松手后标记会一直挂着。
   */
  onShelfDragEnded(cb: () => void): void {
    ipcRenderer.on('shelf:drag-ended', () => cb())
  },
  shelfOpen(path: string): Promise<ShelfOpenResult> {
    return ipcRenderer.invoke('shelf:open', path)
  },
  /**
   * 在文件夹中显示。走 invoke 而不是 send：主进程注册的是 ipcMain.handle，
   * 用 send 发出去的事件没有任何监听者，按钮点了会静默无反应（既有 bug，本次一并修好）。
   */
  shelfShowInFolder(path: string): Promise<ShelfRevealResult> {
    return ipcRenderer.invoke('shelf:show-in-folder', path)
  },
  /** 拖放落盘后广播新列表（本进程内直接调用回调，无序列化歧义） */
  emitShelfAdded(list: ShelfItem[]): void {
    for (const cb of shelfAddedCbs) cb(list)
  },
  onShelfAdded(cb: (list: ShelfItem[]) => void): void {
    shelfAddedCbs.push(cb)
  },
  /**
   * 把拖入的 File 对象转成完整路径。
   * Electron 32+ 移除了 File.path 属性，官方替代就是 webUtils.getPathForFile。
   */
  filePath(file: File): string {
    return webUtils.getPathForFile(file)
  },
  /**
   * 音乐页挂载/卸载时上报「有没有人在用」（SPEC-idle-cost-reclaim）。
   * 主进程靠它算桥接子进程的空闲期：离开音乐页 2 分钟没需求就回收那 116 MB 的常驻 PowerShell。
   * 只在音乐页（MusicPanel）里调，收起态/其它页面不调。
   */
  musicDemand(on: boolean): void {
    ipcRenderer.send('music:demand', on)
  },
  /** 通知页：最近通知列表 + 未读数 */
  notifyList(): Promise<NotifyListResult> {
    return ipcRenderer.invoke('notify:list')
  },
  /** 通知页：手动刷新（切到通知页时调一次） */
  notifyRefresh(): Promise<NotifyListResult> {
    return ipcRenderer.invoke('notify:refresh')
  },
  /** 全部标记已读，返回新未读数 */
  notifyMarkRead(): Promise<number> {
    return ipcRenderer.invoke('notify:mark-read')
  },
  /** 清空通知列表（本地隐藏水位，系统库不动），返回清空后的列表与未读数 */
  notifyClearAll(): Promise<NotifyListResult> {
    return ipcRenderer.invoke('notify:clear-all')
  },
  /** 尝试打开通知来源：优先 launch 深链直达界面，映射不到兜底打开 Windows 通知设置 */
  notifyOpenSource(appName: string, launch: string | null): Promise<boolean> {
    return ipcRenderer.invoke('notify:open-source', appName, launch)
  },
  /** 新消息到岛横幅（主进程 30s 轮询发现新通知时推送；渲染层收起态显示横幅） */
  onNotifyArrived(cb: (item: NotifyItem) => void): void {
    ipcRenderer.on('island:notify-arrived', (_e, item: NotifyItem) => cb(item))
  },
  /**
   * 通知图标后台补齐后推送整份列表（SPEC-perf-no-sync-ps）。
   *
   * 图标解析会起 PowerShell，旧实现是同步的，切到通知页就冻一下；现在拆成后台队列，
   * 列表先出来（缺图的显示文字徽标），补完再推一份带图的新列表。渲染层直接套用，
   * 不重新拉 IPC、不重放淡入、不动已读水位。
   */
  onNotifyIconsUpdated(cb: (r: NotifyListResult) => void): () => void {
    const handler = (_e: unknown, r: NotifyListResult): void => cb(r)
    ipcRenderer.on('island:notify-icons-updated', handler)
    return () => {
      ipcRenderer.removeListener('island:notify-icons-updated', handler)
    }
  },
  /** 横幅显示/隐藏时通知主进程：收起态窗口只有胶囊高，横幅期主进程向上加高窗口，否则横幅渲染在窗口外看不见 */
  setBannerVisible(visible: boolean): void {
    ipcRenderer.send('island:set-banner-visible', visible)
  },
  /** US-039 验证码横幅：主进程剪贴板轮询识别到验证码时推送码字符串 */
  onCodeArrived(cb: (code: string) => void): void {
    ipcRenderer.on('island:code-arrived', (_e, code: string) => cb(code))
  },
  /** 组件全局快捷键 / 菜单「随手记…」（SPEC-page-shortcuts）：主进程推送目标页面索引，
   * 渲染层负责展开并切到该页。返回取消订阅函数（与其它 on* 一致）。 */
  onOpenPage(cb: (page: number) => void): () => void {
    const handler = (_e: Electron.IpcRendererEvent, page: number): void => cb(page)
    ipcRenderer.on('island:open-page', handler)
    return () => {
      ipcRenderer.removeListener('island:open-page', handler)
    }
  },
  /** US-039 点击验证码横幅 → 复制验证码到剪贴板（渲染层 clipboard 已弃用，走主进程） */
  clipboardWriteText(text: string): Promise<boolean> {
    return ipcRenderer.invoke('clipboard:write-text', text)
  },
  /** US-041 全屏避让：主进程隐藏/恢复岛时推送（渲染层收到 hidden=true 收起面板） */
  onAvoidChanged(cb: (hidden: boolean) => void): void {
    ipcRenderer.on('island:avoid-changed', (_e, hidden: boolean) => cb(hidden))
  },
  /** US-041 手动隐藏（渲染层菜单项点击 → 状态机真正隐藏；manualHide 标志在主进程置位） */
  manualHide(): void {
    ipcRenderer.send('island:manual-hide')
  },
  /** US-041 手动隐藏后托盘唤回（托盘 click → 主进程转发给状态机） */
  manualRestore(): void {
    ipcRenderer.send('island:manual-restore')
  },
  /** US-041 横幅临时现身：通知/验证码横幅弹出时 true，收横幅时 false */
  requestTempShow(on: boolean): void {
    ipcRenderer.send('island:temp-show', on)
  },
  /** US-041 鼠标离开岛根（避让临时现身期间上报，主进程决定回隐）。
   * 注意：2026-11-18 起「摸边唤回」不再靠 4px 感应窗，主进程自己看光标坐标；
   * 这条只用于「鼠标离开岛 → 收起」。 */
  edgeLeave(): void {
    ipcRenderer.send('island:edge-leave')
  },
  /** 日程：列 / 增（文本 + 可选 'HH:mm' + 可选 'YYYY-MM-DD'）/ 勾选切换 / 删，全部返回最新全量列表 */
  scheduleList(): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:list')
  },
  scheduleAdd(
    text: string,
    time: string | null,
    day?: string | null,
    repeat?: ScheduleRepeat,
    repeatUntil?: string | null
  ): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:add', text, time, day ?? null, repeat ?? 'none', repeatUntil ?? null)
  },
  scheduleToggle(id: string): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:toggle', id)
  },
  scheduleRemove(id: string): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:remove', id)
  },
  /** 清除某一天已完成的日程（SPEC-clear-completed-todos）：待办页「清除已完成」用 */
  scheduleClearDoneDay(day: string): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:clear-done-day', day)
  },
  /** 编辑日程：payload 给哪个字段改哪个（text/time/day/repeat/repeatUntil），主进程负责规范化与提醒标记重置 */
  scheduleEdit(
    id: string,
    payload: {
      text?: string
      time?: string | null
      day?: string | null
      repeat?: ScheduleRepeat
      repeatUntil?: string | null
    }
  ): Promise<ScheduleItem[]> {
    return ipcRenderer.invoke('schedule:edit', id, payload)
  }
}

/** 日程条目（与主进程 scheduleStore 保持一致） */
export interface ScheduleItem {
  id: string
  text: string
  day: string // 'YYYY-MM-DD'
  time: string | null
  done: boolean
  reminded: boolean
  /** 上次提醒的毫秒时间戳；null = 还没提醒过（SPEC-schedule-repeat-remind） */
  lastRemindedAt: number | null
  /** 重复规则；旧数据按 'none'（SPEC-repeat-schedule） */
  repeat: ScheduleRepeat
  /** 重复结束日期（含当天）；null = 不限 */
  repeatUntil: string | null
  /** 每月重复锚定的几号（1-31）；只有 monthly 有值 */
  repeatDay: number | null
  createdAt: number
}

/** 导出结果（与主进程 exportStore.ExportResult 保持一致） */
export interface ExportResult {
  ok: boolean
  canceled?: boolean
  path?: string
  reason?: 'canceled' | 'empty' | 'failed'
  detail?: string
}

/** 导入结果（与主进程 importStore.ImportResult 保持一致） */
export interface ImportResult {
  ok: boolean
  canceled?: boolean
  added?: { todos: number; schedule: number; notes: number }
  skipped?: { todos: number; schedule: number; notes: number }
  reason?: 'canceled' | 'invalid' | 'failed'
  detail?: string
}

/** 界面偏好（US-032，与主进程 prefsStore 保持一致） */
export interface PagesCustom {
  pages: number[]
  collapsed: Record<'pet' | 'clock' | 'battery' | 'net' | 'todo' | 'bell', boolean>
  /** 收起态组件从左到右的顺序（美化-02） */
  order: ('pet' | 'clock' | 'battery' | 'net' | 'todo' | 'bell')[]
}

export interface PrefsShape {
  pagesCustom?: PagesCustom
  shelfView?: 'lg' | 'list'
  /** 音乐页一次性补入标记（SPEC-music-page）；老用户升级后补过就置 true，不再补第二次 */
  musicIntro?: boolean
  /** 随手记页一次性补入标记（SPEC-quick-notes）；同上 */
  noteIntro?: boolean
  /** 桌宠皮肤 id（SPEC-deskpet-skin）；缺失=默认 capsule，保持升级前的老形象 */
  petSkin?: PetSkinId
  /** 桌宠出现模式（SPEC-deskpet-skin）；缺失=island */
  petMode?: PetMode
  /** 出岛方式（SPEC-pet-out-mode）；缺失时按 petMode 推导，默认 window */
  petOutMode?: PetOutMode
  /** 桌宠独立小窗口位置（SPEC-deskpet-out）；缺失=首次出现在主屏右下角 */
  petWindowPos?: PetWindowPos
  /** 全屏避让策略（SPEC-avoid-mode-and-latency）；缺失=maximized（最大化与真全屏都避让） */
  avoidMode?: AvoidMode
  /** 网易云后台控制三档（SPEC-netease-cdp-mode）；缺失=auto */
  neteaseCdpMode?: NeteaseCdpMode
  /** 时钟显示档位（SPEC-clock-date-format）；缺失=time（仅时间） */
  clockFormat?: ClockFormat
  /** 日程重复提醒间隔（SPEC-schedule-repeat-remind，分钟）；缺失=10，0=不重复 */
  scheduleRemindEvery?: 0 | 5 | 10 | 15 | 30
  /** 岛的主题（SPEC-island-themes）；缺失=glass-light（亮色乳白玻璃） */
  islandTheme?: IslandTheme
  /** 透明玻璃的文字颜色（SPEC-glass-clear-ink-option）；缺失=dark，其它主题忽略 */
  islandClearInk?: ClearInk
  /** 「词」第二下是否召唤桌面歌词（SPEC-desktop-lyric-setting）；缺失=true */
  desktopLyricEnabled?: boolean
  /** 收起态歌词条（SPEC-collapsed-lyric-bar）；缺失=true，开启时收起态常驻音乐检测 */
  collapsedLyric?: boolean
  /**
   * 各组件全局快捷键（SPEC-page-shortcuts）：只存用户显式设置的值；
   * 缺失 = 组件默认（目前只有随手记默认 Control+Alt+N）。
   */
  shortcuts?: ShortcutMap
  /**
   * 组件网格各卡尺寸（SPEC-widget-sizes）：键 = 页面索引字符串，缺失 = 小卡。
   * 放在顶层而不是 pagesCustom：设置窗口写页面顺序时会整体替换 pagesCustom。
   */
  widgetSizes?: WidgetSizes
  /** 通知是否进岛（SPEC-preview-feedback-2）；缺失/true = 进岛，false = 全部不进岛 */
  notifyInIsland?: boolean
}

/** 设置组件全局快捷键的结果（SPEC-page-shortcuts） */
export interface ShortcutResult {
  ok: boolean
  /** 处理后的组合键；null = 该组件未设置（清除后且没有默认） */
  accelerator: string | null
  /** 失败原因：occupied=被其它程序占用；invalid=格式不支持；used=已分配给另一组件 */
  error?: 'occupied' | 'invalid' | 'failed' | 'used'
  /** error=used 时，占用这个组合的组件 */
  usedBy?: ShortcutKey
  /** 已保存但该组件页在「页面管理」里被关闭，重新打开后才会注册 */
  inactive?: boolean
}
contextBridge.exposeInMainWorld('island', api)

export type IslandApi = typeof api
