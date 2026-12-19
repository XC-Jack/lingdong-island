# SPEC-glass-light-veil-layer：亮色玻璃偶发「完全透明」的兜底底图层级修复

- 建立日期：2026-12-19
- 对应基线提交：`6b4f9a0`（main）
- 任务分支：`fix-glass-light-veil-layer`
- 用户背景：用户反馈亮色玻璃皮肤有时候会完全透明，看起来像直接串到了透明玻璃（glass-clear）皮肤。要求排查原因并修复。

## 一、原因

1. `[实测]` 亮色玻璃正常走持续抓屏流时，`<canvas className="island-backdrop">` 在 `.island-veil` **之前**渲染（`src/renderer/src/App.tsx` 约 7136–7154 行），二者同处 `.island` 的 stacking context（`isolation: isolate`）且都是 `position:absolute; z-index:-1`（`src/renderer/src/styles.css:531-550`），DOM 顺序靠后的 `.island-veil` 盖在画布上，62% 乳白层生效，显示正常。
2. `[实测]` 持续流失败或轨道 `ended` 时（`App.tsx` 的 `startSnapshot()` 兜底路径），渲染的是 `div.island-backdrop`（`style.backgroundImage` 快照），它在 JSX 中排在 `.island-veil` **之后**，同样 `z-index:-1`；不透明桌面截图盖住了 veil，而 `.island` 自身背景又在它之下，于是亮色玻璃只剩模糊桌面透出，观感与透明玻璃皮肤一致（深色文字）。
3. `[实测]` 无头 Chrome 最小复现：backdrop 在前 + veil 在后 → 采样 `158,158,255`（乳白正常）；veil 在前 + backdrop 在后 → 采样 `0,0,255`（完全被盖）；给 backdrop 单独 `z-index:-2` → 恢复 `158,158,255`。见 `.tmp/layer-test2.html`、`.tmp/layer-test2.png`。
4. `[推断]` 触发条件：仅当某次运行进入快照兜底路径（开机自启早期抓屏被拒、抓屏流 `ended` 如锁屏/驱动重置/通道被占用等）才出现，并且兜底不会自动重试回持续流，所以表现为偶发、一旦出现就整段会话停在透明状态，重启后流成功即恢复。具体现场触发时机未在用户机器上抓到日志。

## 二、目标

1. 无论底图来自持续流画布还是快照兜底 `div`，`.island-veil` 始终压在底图之上，亮色、暗色、透明玻璃的乳白/染色层在所有路径下都生效。
2. 不改变正常持续流路径的观感。

## 三、修改范围

| 文件 | 改动 |
|---|---|
| `src/renderer/src/styles.css` | `.island-backdrop` 用 `z-index:-2`，`.island-veil` 用 `z-index:-1`；同步注释 |
| `src/renderer/src/App.tsx` | 把兜底 `div.island-backdrop` 移到 `.island-veil` 之前，DOM 顺序与图层顺序一致 |
| `docs/facts/视觉设计规范.md` | 更新第 4 条层级说明（底图 `-2`、veil `-1`） |
| `docs/状态.md` | 追加本轮一句话状态 |
| `docs/Spec/SPEC-glass-light-veil-layer.md` | 本 SPEC |

**不动**：抓屏流/快照逻辑本身、主题切换与偏好存储、`.island` 的 `isolation/position/overflow`、各主题颜色与滤镜参数。

## 四、预期行为

1. 持续流路径：canvas（`z-index:-2`）→ veil（`z-index:-1`）→ 岛内容，观感与修复前一致。
2. 快照兜底路径：兜底 div（`z-index:-2`）→ veil（`z-index:-1`）→ 岛内容；亮色玻璃保持乳白 veil，不再被截图整片盖住而看起来全透明。
3. 暗色玻璃、透明玻璃同样受益于明确的层级顺序；`mono` 不渲染这两层，不受影响。

## 五、必要依赖

不新增依赖。纯 CSS 层叠与 JSX 子元素顺序调整。

## 六、验收条件

- [x] `npm run typecheck`、`npm run build` EXIT=0。
- [x] 构建产物 CSS 中 `.island-backdrop` 为 `z-index:-2`、`.island-veil` 为 `z-index:-1`（grep 产物确认）。
- [x] 用构建产物 CSS + 无头 Chrome 对「veil 在前 + 兜底 div 在后」组合采样，像素不再被底图颜色独占，呈现 veil 叠加结果。
- [x] 静态核对 JSX 顺序：兜底 div 在 `.island-veil` 之前。
- [ ] 不验证：真实开机自启早于桌面就绪时的抓屏失败现场（需真机登录时序，本轮未复现）；完整 Electron e2e 因本机提交内存紧张未跑（说明在状态文档）。

## 七、不做什么

- 不改抓屏失败后的自动重试/恢复策略（另开 SPEC）。
- 不调整任何主题配色、滤镜、圆角、动画。
- 不合并回 `main`、不打包、不升版本号、不推送（须用户另行授权）。

## 八、自检记录

- `[实测]` `npm run typecheck` EXIT=0；`npm run build` EXIT=0。
- `[实测]` 产物 `out/renderer/assets/index-D9wS9DR2.css` 含 `.island-backdrop{z-index:-2}`、`.island-veil{z-index:-1}`。
- `[实测]` 无头 Chrome（`--disable-gpu`，窗口 300×280，`file:///` 加载 `.tmp/built-css-layer-test.html`，直接引用构建产物 CSS）三组采样：`veil 在前 + 兜底 div 在后` y=40 → `156,145,229`；`backdrop 在前 + veil 在后` y=110 → `156,145,229`；`canvas + veil` y=180 → `156,145,230`。三组一致（底图为纯蓝 `0,0,255`，若被盖住应得 `0,0,255`），证明兜底路径 veil 恢复生效且与正常路径一致。
- `[实测]` 修复前同一最小实验（`.tmp/layer-test2.png`）：`veil 在前 + backdrop 在后` 采样 `0,0,255`（被盖）；backdrop `z-index:-2` 后恢复 `158,158,255`。
- 未验证：真实登录早期抓屏失败路径的端到端现场；完整 Electron e2e 未跑（系统提交内存余量约 358MB，且运行中的开发预览不能被停止）。
