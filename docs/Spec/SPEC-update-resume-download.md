# SPEC-update-resume-download：应用内更新下载断点续传与断线自动重试

- 建立日期：2026-12-19
- 对应基线提交：`544c25d`（main）
- 任务分支：`update-resume-download`
- 用户背景：应用内下载最新版时开着加速器，经常下到一半又重新从 0 下载；点「暂停」再点「继续下载」也变回从零下载。用户要求排查原因并解决。

## 一、原因

1. `[实测]` `electron-updater@6.8.11` 的 `ElectronHttpExecutor.download` / `HttpExecutor.doDownload`（`node_modules/builder-util-runtime/out/httpExecutor.js:242`、`electron-updater/out/electronHttpExecutor.js`）只有一次性流式下载：没有 `Range` 续传，也不对断流做重试；流的 `error` 直接让整个 `downloadUpdate` 失败。
2. `[实测]` `src/main/updater.ts` 下载失败 catch 分支调用 `clearPendingDownload()` 删除 `pending`；暂停分支也是取消传输后清空 `pending`，并把文案写成「继续会从头下载」。所以任何一次连接重置或暂停都会丢掉已有字节。
3. `[实测]` 存在缓存安装包时默认走差分下载（blockmap + 多段请求），在国内/加速器网络下更容易被重置，失败后回退全量同样从 0 开始。

## 二、目标

1. 应用内下载支持真正的断点续传：连接中断（加速器重置、超时、服务端提前断开）后自动按已完成字节数续传，不再从 0 开始。
2. 暂停下载保留已下载部分；点「继续下载」从断点接着下。
3. 取消下载仍清掉半截文件，不留残留；下载完成后仍按原流程校验 `sha512` 并走「重启并安装」（`quitAndInstall`）。

## 三、修改范围

| 文件 | 改动 |
|---|---|
| `src/main/resumableDownload.ts` | 新增：基于 Electron `net.request` 的可续传下载器（`Range`/`206`/`If-Range`、超时与断流自动重试、进度回调、sha512 校验） |
| `src/main/updater.ts` | 用可续传下载器替换 `autoUpdater.httpExecutor.download`；始终全量下载（禁用差分）；暂停保留断点、取消清理断点；错误不再清理断点；日志 |
| `src/shared/types.ts` | 更新 `paused` 阶段注释 |
| `src/preload/index.ts` | 更新暂停注释 |
| `src/renderer/src/settings/SettingsApp.tsx` | 暂停文案从「继续会从头下载」改为「继续会接着下载」 |
| `docs/facts/功能清单.md` | 同步更新下载控制行为说明 |
| `docs/状态.md` | 追加本轮一句话状态 |
| `docs/Spec/SPEC-update-resume-download.md` | 本 SPEC |

**不动**：检查更新时机与提示去重、安装流程（`quitAndInstall`）、GitHub Release 结构、安装包命名规则、直接下载（浏览器）入口。

## 四、预期行为

1. **断点数据**：下载中的半截文件放在 `%LOCALAPPDATA%\<app.name>-updater\resume\download.part`，元数据 `resume\meta.json` 记录目标 URL、`sha512`、总大小、`ETag`/`Last-Modified`。换版本（`sha512` 或 URL 不一致）自动作废旧断点。
2. **断线自动重试**：请求带 `Range: bytes=<已下载>-`（带上 `If-Range` 防内容变化）；收到 `206` 追加写入，收到 `200`（服务端不支持 Range）从头写入。网络错误 / 超时（30 秒无数据）/ 提前断开时：本次有新增字节就立即退避后继续续传；连续 5 次没有新增字节才报错。重试耗尽的错误状态下保留断点，点「重试」仍从断点接着下。
3. **暂停 / 继续**：下载中点「暂停」只中断当前请求，保留断点，状态 `paused`，文案「已暂停在 N%，继续会接着下载」；点「继续下载」从已有字节续传，起始百分比按断点计算，不回到 0%。
4. **取消**：下载中或暂停中点「取消」清掉 `resume` 与 `pending`，回到「可下载」状态。
5. **完成**：文件大小达到 `Content-Range`/`Content-Length` 后校验 `sha512`，通过后交给 `electron-updater` 走原有 `update-downloaded` →「重启并安装」；校验失败删除断点并报「下载校验失败，请重试」。
6. **差分下载**：始终禁用（`disableDifferentialDownload = true`），避免 blockmap 请求在加速器下失败或无谓等待；有已下载完整缓存时仍由 `electron-updater` 直接复用。
7. **代理**：继续使用 Electron 网络栈（`session.fromPartition('electron-updater')`），与更新检查走同一套系统代理/加速器。

## 五、必要依赖

不新增 npm 依赖。仅使用 Electron 自带 `net` / `session`、Node 标准库与 `electron-updater` 已导出的 `CancellationToken`。

## 六、验收条件

- [ ] `npm run typecheck`、`npm run build` EXIT=0。
- [ ] 下载器探针（本机 Electron + 本地 HTTP 服务，支持 Range）：
  - 服务端在前两次连接各传一段后强制断开：自动续传（观察到 `Range: bytes=...`），最终文件与源文件 SHA256 一致，不从头重下。
  - 下载中触发取消令牌：Promise 以 `CancellationError` 结束，`download.part` 保留；再次下载从已有字节续传并校验通过。
  - 服务端忽略 Range 返回 `200`：正常从头写完并通过校验。
  - 下载中服务端保持连接不发数据：30 秒超时后自动中断并续传（可用较短超时探针验证逻辑）。
- [ ] 渲染层与主进程类型检查通过；设置页暂停文案已更新（grep/构建产物确认）。
- [ ] 开发版预览可正常启动（`npm start`），设置页无报错。
- [ ] 回归：`e2e-update-browser.mjs`、`e2e-settings-shell.mjs` 通过。

## 七、不做什么

- 不做多线程/分段并发下载。
- 不改检查更新接口、提示节奏、Release 流程。
- 不改动「直接下载」浏览器入口与安装包缓存保护规则。
- 不引入第三方下载库。

## 八、自检记录

| 日期 | 执行内容 | 结果 | 未验证部分 |
|---|---|---|---|
| 2026-12-19 | `npm run typecheck` | EXIT=0 | — |
| 2026-12-19 | `npm run build` | EXIT=0 | — |
| 2026-12-19 | 下载器探针 `.tmp/probe-download.cjs`（Electron + 本地支持 Range 的 HTTP 服务，5 场景） | **全 PASS**：① 断线两次各 500KB 自动续传（请求 Range `bytes=512001-` → `bytes=1024002-`，最终 SHA256 与源一致，进度到 100）；② 暂停（取消令牌）后保留 524288–589824 B 断点、`readResumePercent` > 0，继续时 `Range=bytes=<断点>-` 续传完成且完成清空 `resume`；③ 服务端忽略 Range 返回 200 时从 0 重写并通过哈希；④ 800ms 无数据超时后从 `bytes=819200-` 续传；⑤ 取消后 `clearResumeDownload` 清空目录 | 未接真实加速器 |
| 2026-12-19 | `electron-updater` 集成探针 `.tmp/probe-updater`（本地 generic feed + 真实 `autoUpdater.downloadUpdate` + 替换 `httpExecutor.download`），`--mode=drop` / `--mode=pause` | **两模式 PASS**：drop 经 3 次请求（无 Range → `bytes=512001-` → `bytes=1024002-`）触发 `update-downloaded`；pause 取消时 Promise 以 `CancellationError` 结束、无 `error` 事件、保留断点，继续从 `bytes=524288-`/`589824-` 续传；两模式最终文件 SHA256 与源一致、`resume` 目录完成即清 | 本地服务，非真实 GitHub 网络 |
| 2026-12-19 | `curl -sL -H "Range: bytes=0-1023"` 请求 v0.6.16 Release 安装包 | `status=206`、下载 1024 字节（最终跳转 `release-assets.githubusercontent.com`），确认真实资产支持 Range | 未经应用内下载真实 124 MB 全包（本机未开加速器，Electron 直连 GitHub 出现 `ERR_CONNECTION_RESET/TIMED_OUT`） |
| 2026-12-19 | `env -u ELECTRON_RUN_AS_NODE node scripts/e2e-update-browser.mjs` | **PASS 21 / FAIL 0** | — |
| 2026-12-19 | `env -u ELECTRON_RUN_AS_NODE node scripts/e2e-settings-shell.mjs` | **PASS 60 / FAIL 0** | — |
| 2026-12-19 | 暂停文案与类型/接口注释 | `SettingsApp.tsx` 已改「已暂停在 N%，继续会接着下载」；`types.ts` / `preload` 注释同步；构建通过 | 安装版界面未实点 |

## 九、验收记录

| 日期 | 验收人/会话 | 针对提交 | 结论 |
|---|---|---|---|
| 2026-12-19 | 用户确认合并（原话「先合并就行，我还有一个问题，先不用打包」） | `4570ed0` / 合并提交 `a26ebc1` | 已以 `--no-ff` 合入 `main`；本机未打包、未升版本号、未推送、未发 Release；真实 GitHub/加速器整包下载待在后续新包上复验 |
