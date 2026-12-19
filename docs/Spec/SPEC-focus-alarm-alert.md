# SPEC：专注·喝水提醒改成闹钟式（响铃 + 置顶提醒窗）

## 一、目标

用户 2026-12-19 反馈：

1. 定时提醒（喝水、起身活动、护眼休息等）到点后只是一条系统通知，几秒就消失、没有专门的声音，很不明显，等于「没有提醒我」。
2. 希望像闹钟一样：到点有声音，而且要一直提醒到用户点掉为止。

本次把专注结束、喝水、其它定时提醒这三类到点事件统一改成「闹钟式」：弹出一个置顶提醒小窗并循环响铃，点「已完成 / 知道了」才停止响铃并重新计时。

## 二、修改范围

- `src/shared/types.ts`：`WATER_INTERVALS` 增加 `1`、`5` 两档（便于现场测试）；新增 `FocusAlert` / `FocusAlertKind`；`FocusState` 增加 `alerts: FocusAlert[]`。
- `src/main/focusStore.ts`：内存里维护待确认提醒队列 `alerts`；专注结束 / 喝水到点 / 其它提醒到点入队；新增 `focus:alert-ack`（点按钮完成）、通知队列变化回调 `onAlertsChange`；停用、移除、设置页点「已完成」、点系统通知时同步清掉对应待确认提醒。
- `src/main/alertWindow.ts`（新增）：置顶无边框提醒小窗的创建、定位、按队列条数调整高度、队列清空时隐藏、退出时强制销毁；`ISLAND_NO_FOCUS_ALERT=1` 时不显示窗口（供旧 e2e 隔离）。
- `src/renderer/alert.html`、`src/renderer/src/alert/{main.tsx,AlertApp.tsx,alert.css}`（新增）：提醒小窗界面 + Web Audio 合成循环响铃；`ISLAND_NO_FOCUS_SOUND=1` 时静音。
- `electron.vite.config.ts`：renderer 增加 `alert` 入口。
- `src/preload/index.ts`：暴露 `focusAlertAck(id)`、只读 `focusSoundEnabled`。
- `src/renderer/src/settings/FocusSection.tsx`：卡片提示文案改成「到点弹提醒窗并响铃」；说明提醒从添加/打开应用时刻起计时。
- `src/main/index.ts`：`setupFocusStore` 传入提醒窗回调；`quitApp` 前关闭提醒窗。
- `scripts/e2e-alert.mjs`（新增）；既有专注 e2e 脚本的启动环境补 `ISLAND_NO_FOCUS_ALERT=1` / `ISLAND_NO_FOCUS_SOUND=1` 隔离钩子，并适配新增的短间隔档位。
- 同步 `docs/facts/功能清单.md`、`docs/facts/数据规则.md`、`docs/facts/技术方案.md`、`docs/facts/视觉设计规范.md`、`docs/状态.md`。

## 三、预期行为

- 到点事件（专注自然结束 / 喝水到点 / 其它提醒到点）仍保留原有的 Windows 系统通知，同时加入待确认提醒队列。
- 队列非空时：在主显示器工作区居中弹出一个置顶（`screen-saver` 层级）的无边框深色提醒小窗，循环播放三声一组的提示音，直到队列清空才停止并隐藏。
- 每条提醒显示标题 + 说明 + 一个主按钮：专注结束为「知道了」，喝水 / 其它提醒为「已完成」。
- 点主按钮：该条移出队列；喝水额外杯数 +1 并重新计时；其它提醒重新计时；专注只消掉提醒。全部点掉后停止响铃、窗口隐藏。
- 同一来源正在响铃时不重复入队；多条同时到点会在同一个窗里纵向列出，各有各的按钮，全部确认后才停响。
- 待确认提醒存在时，关闭提醒窗的请求（Alt+F4 等）被拦下；只有点按钮才能消掉。退出应用时直接销毁提醒窗，不阻塞退出。
- 停用 / 移除某条提醒、在设置页点「已完成 / 喝了一杯」、点系统通知，都会同步清掉对应的待确认提醒。
- 喝水与其它提醒的间隔白名单变为 `1 / 5 / 30 / 45 / 60 / 90 / 120` 分钟（默认仍 60）。
- 提醒队列只在内存，不写入 `focus.json`；应用重启后不补响旧提醒。
- 旧数据兼容：`focus.json` 读取规则不变；`FocusState.alerts` 现场计算。

## 四、必要依赖

无新增依赖。响铃用浏览器内置 Web Audio API 实时合成，不引入音频文件；提醒窗复用现有 Electron `BrowserWindow` + preload 模式（与快速记一条小窗一致）。

## 五、验收条件

1. `npm run typecheck` / `npm run build` EXIT=0。
2. `scripts/e2e-alert.mjs` PASS：其它提醒到点入队并弹出提醒窗 DOM、点「已完成」后队列清空且重新计时、窗口隐藏；喝水到点入队、点「已完成」后杯数 +1 并重新计时；专注结束入队「知道了」、点掉后清空；间隔 1 / 5 被接受；停用提醒同步清掉待确认提醒。
3. 既有 `e2e-focus`、`e2e-reminders`、`e2e-focus-lifecycle` 全部 PASS（旧行为不回归）。
4. 预览版人工验证：把某条提醒间隔调到 1 分钟，到点看到置顶提醒窗并听到循环响铃；点「已完成」后响铃停止、窗口消失、该行倒计时从满间隔重新开始。

## 六、不做什么

- 不做贪睡 / 稍后提醒（snooze）、自定义铃声、音量设置、免打扰时段。
- 不做提醒历史、统计、连续天数。
- 不改专注时长档位、不改托盘菜单结构、不新增岛内页面。
- 不把待确认提醒队列落盘，不跨重启恢复响铃。
- 不改系统通知的现有文案与触发时机。

## 七、自检记录（2026-12-19）

- `npm run typecheck` EXIT=0、`npm run build` EXIT=0 `[实测]`。
- 新增 `scripts/e2e-alert.mjs` **PASS** `[实测]`：A 其它提醒到点入队、提醒窗 DOM 标题/按钮、点「已完成」后清空并重新计时、窗口隐藏；B 1 / 5 分钟短间隔被白名单接受；C 喝水 + 其它提醒同时到点、同一窗两个按钮、点喝水「已完成」杯数 3→4 并重新计时、停用其它提醒同步清掉待确认提醒与窗口隐藏；D 专注自然结束入队「专注结束」+「知道了」，点掉后清空。
- 既有回归 `[实测]`：`scripts/e2e-focus.mjs` PASS、`scripts/e2e-reminders.mjs` PASS（A–J 全过）、`scripts/e2e-focus-lifecycle.mjs` PASS（A–G 全过）。
- 探针截图 `[实测]`：隔离数据目录启动 dev electron，喝水 + 起身活动同时到点，`.tmp/probe-alert.png` 显示 400×212 置顶深色提醒窗，两条提醒各自带「已完成」按钮；第一次探针发现窗口下方留白偏多，已收紧高度常量后重拍确认。
- 未验证：真实听觉上的响铃音量与音色（自动化只用 `ISLAND_NO_FOCUS_SOUND=1` 静音运行；`autoplayPolicy: 'no-user-gesture-required'` 已配、AudioContext 可创建，但响铃是否足够醒目需用户预览确认）；提醒窗 `alwaysOnTop` 在真实全屏游戏 / 多显示器下的表现；Alt+F4 拦截的真实键盘路径（只做了代码拦截，未脚本化实测）；打包安装版（按工程规则预览确认后再合并、按批打包）。

## 八、用户委托测试记录（2026-12-19）

用户另起一个 AI 会话，对固定提交 `c36761d`（任务提交 `9c1ed9d` + 文档提交 `c36761d`）做预览版与隔离数据目录 CDP 实测，报告抄录要点：

- 通过 `[实测]`：`npm run typecheck` / `npm run build` EXIT=0；`e2e-alert` / `e2e-focus` / `e2e-reminders` / `e2e-focus-lifecycle` 全 PASS。
- 通过 `[实测]`：起身活动到点弹出置顶居中窗、按钮「已完成」、关闭请求拦得住、点后清空并重新计时「距下次约 1 分钟」；喝水到点杯数 3→4 并重新计时、窗口隐藏；专注结束「专注结束 / 知道了」点后清空隐藏；多条同时到点同窗纵向列出、点一条剩一条、全点完才隐藏；响铃中停用 / 移除 / 设置页「喝了一杯 / 已完成」同步清队列；间隔白名单 `[1,5,30,45,60,90,120]`；队列只在内存不写 `focus.json`；同来源不重复入队。
- 通过 `[实测]`：真实 Alt+F4 按键序列（ALT down → F4 down/up → ALT up）发到提醒窗，窗口存活、仍 visible/topmost，点「已完成」后 alerts=0、窗口 hidden。
- 通过 `[实测]`：最大化记事本压层下提醒窗仍 visible/topmost、位置尺寸不变、桌面截图可见浮在上层。
- 通过 `[实测]`：AudioContext `state=running`、`sampleRate=48000`、`baseLatency=0.01s`、`focusSoundEnabled=true`，无音频 / 控制台报错（音量音色属人耳判断，未评估）。
- 未验证 / 受限：真实鼠标点系统通知消队列（toast 瞬时消失且宿主窗口不暴露 UIA，坐标点击 5 轮未命中；应用侧 `通知 onClick → resetReminder → clearAlerts` 链路与 IPC 由 `e2e-reminders` D 段覆盖，框架层 toast 点击事件本轮未真实触发，待虚拟桌面恢复后复验）；多显示器置顶（本机仅单屏）；独占全屏游戏下置顶（无真实游戏环境）。
- 小观察（非阻断，未改代码）：其它提醒行的 `‹` 步进器没带 `data-interval-prev` 测试钩子（喝水行有 `data-interval-prev="water"`），按钮功能正常；现有 e2e 用不到，暂不补。
