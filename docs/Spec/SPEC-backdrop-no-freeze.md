# SPEC-backdrop-no-freeze：底图刷新不允许永久停住

> 事实依据：[`docs/facts/技术方案.md`](../facts/技术方案.md)（真透视底图链路）。
> 前序：[`SPEC-backdrop-refresh-fast.md`](SPEC-backdrop-refresh-fast.md)、
> [`SPEC-backdrop-capture-idle.md`](SPEC-backdrop-capture-idle.md)。
> 本 SPEC 只写本次差异，不复制产品设定。

## 一、目标

用户反馈（2026-11-29，截图）：黑窗已经移到岛背后很久，玻璃仍整块是蓝的（壁纸色），
「等了很久还是没变」。若底图链路正常，窗口顶边以下的行应该采到黑色——整块均匀的蓝
说明显示的是**很早以前抓到的一张图，之后一次都没更新**。

代码里存在两条「永久停住」路径：

1. **主进程**：`island:backdrop` 用 `backdropBusy` 防重入。若某次 `desktopCapturer.getSources`
   挂住不返回（DWM/显卡驱动抽风），`finally` 永不执行，`backdropBusy` 永远为 true，
   之后每一拍都直接返回 null。
2. **渲染层**：抓取循环是「拉一次 → 再排下一拍」。IPC 永不返回时 `.then` 不触发，
   循环就断在那儿，不会再重试——即使主进程后来恢复也一样。

两条都要加超时兜底，让链路无论遇到什么都能自己爬起来。

## 二、修改范围

| 文件 | 改什么 |
|---|---|
| `src/main/index.ts` | `backdropBusy` 加起始时刻与 5s 看门狗；用序号保证「迟到的旧调用」不会清掉新一轮的 busy 标记 |
| `src/renderer/src/App.tsx` | `pull()` 外包 4s 超时：超时按「没拿到」处理，循环照常排下一拍 |

抓屏实现、缩略图比例、插值、闸门、刷新间隔（2s）全部不动。

## 三、预期行为

- 正常情况：行为与现在完全一致（约 2s 一次，超时不会触发）。
- 抓屏挂住：渲染层 4s 后当作失败，1.5s 后重试；主进程在 5s 后放行新一轮抓取。
- 挂住的旧调用后来返回了：不得把新一轮抓取的 busy 标记清掉（序号判定），也不得回灌旧图。
- 恢复后底图在约 2~3 秒内跟上真实桌面。

## 四、必要依赖

无新增依赖。

## 五、验收条件

1. 正常路径：黑窗放到岛背后，约 3s 内底图变黑（与 `SPEC-backdrop-refresh-fast` 相同）。
2. 渲染层：人为让 IPC 永不返回（临时探针覆盖 `window.island.islandBackdrop` 为不 resolve 的 Promise）
   时，循环仍按 4s 超时继续发起下一次请求（统计调用次数持续增长）。
3. 主进程：`desktopCapturer` 挂住后，5s 后下一次请求能真正进入抓取分支（临时探针计时或日志确认）。
4. `npm run typecheck`、`npm run build` 通过。

## 六、不做什么

- 不改抓屏 API、不改缩略图比例与模糊参数。
- 不加「底图刷新失败」的用户提示（静默，底图是锦上添花）。
- 不引入后台定时器：仍然由渲染层按需拉取。
