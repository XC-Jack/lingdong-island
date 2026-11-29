# SPEC-glass-clear-ink-option：透明玻璃主题增加「白字 / 黑字」选择

> 事实依据：[`docs/facts/视觉设计规范.md`](../facts/视觉设计规范.md)（色彩系统、四套主题）。
> 前序 SPEC：[`SPEC-glass-clear.md`](SPEC-glass-clear.md)（主题本体）、
> [`SPEC-glass-clear-black-text.md`](SPEC-glass-clear-black-text.md)（本轮先把文字改成固定黑字）。
> 本 SPEC 只写本次差异，不复制产品设定。

## 一、目标

在「设置 → 外观」里，为「透明玻璃」主题增加**文字颜色选择**：白字 / 黑字。
用户原话（2026-11-29）：「在设置里面外观这个皮肤这里添加一个选择就是一个是白字体一个是黑字体」。

两套颜色的完整 token 都保留：白字版是主题最初的样子（适合深色壁纸），黑字版是本轮
`SPEC-glass-clear-black-text` 的成果（适合亮页面）。选择立即生效、重启后保持。

**只影响 `glass-clear` 主题。** 另外三套主题不显示这个选择，也不读这个偏好。

## 二、修改范围

| 文件 | 改什么 |
|---|---|
| `src/shared/types.ts` | 新增 `ClearInk = 'dark' \| 'light'`，注明只对 `glass-clear` 有意义 |
| `src/preload/index.ts` | `PrefsShape` 增加 `islandClearInk?: ClearInk` |
| `src/main/prefsStore.ts` | 增加字段、`normalizeClearInk()`、`load()` 与 `applyPatch()` 的读写；缺失 = `dark`，不主动写盘 |
| `src/renderer/src/App.tsx` | 新增 `applyIslandClearInk()`：把偏好落到 `<html data-clear-ink>`；启动回填与 `onPrefsChanged` 广播都同步 |
| `src/renderer/src/styles.css` | `[data-theme='glass-clear'][data-clear-ink='light']` 白字 token 块（取回改版前的白字配色）；无底图兜底按墨色分开 |
| `src/renderer/src/settings/ThemeSection.tsx` | 选中「透明玻璃」时出现「文字颜色：白字 / 黑字」；写 `prefs.islandClearInk`；预览与描述同步 |
| `src/renderer/src/settings/settings.css` | 选择控件样式；第 4 张预览卡按当前墨色显示浅/深桌布与黑/白示意字 |
| `docs/facts/视觉设计规范.md`、`功能清单.md` | 同步「文字颜色可选」的事实 |

## 三、预期行为

### 3.1 偏好与生效

- `islandClearInk`：`dark`（深色文字，默认）/ `light`（白色文字）。
- 缺失、非法值一律按 `dark`。
- 切换后岛当场换色，不用重启；设置窗口与岛通过 `prefs:set` 广播同步。
- 只在 `glass-clear` 主题下可见该选择；切到其它主题时选择入口隐藏，但偏好保留。

### 3.2 两套配色

- **黑字（dark）**：沿用 `SPEC-glass-clear-black-text` 的整套亮底配色
  （深色文字、黑叠加控件面/描边、浅色浮层、B 的深一档强调色/语义色、浅色无底图兜底）。
- **白字（light）**：白字与白透明次要档、深色浮层、浅蓝强调色与浅色系语义色、深色无底图兜底。
  **控件面与描边用黑叠加**（2026-11-29 用户预览后反馈「白字版像蒙了一层雾，除了字色还有区别」，
  确认那层雾来自原来的「加白」控件面/描边；改为黑叠加后只保留白色文字，玻璃恢复清透）。
- 玻璃材质、模糊参数、字体、组件网格布局两套完全相同。

### 3.3 设置界面

- 主题卡「透明玻璃」描述改为「玻璃本身几乎不染色，颜色全来自桌面，文字颜色可选」。
- 选中透明玻璃时，主题列表下方出现一行「文字颜色」，两个选项「白字」「黑字」，当前项高亮。
- 第 4 张预览卡跟着当前墨色变：黑字用浅色桌布 + 黑色示意字；白字用深色桌布 + 白色示意字。

## 四、必要依赖

无新增依赖。沿用既有偏好链路与 CSS token 机制。

## 五、验收条件

1. 设置 → 外观 → 点「透明玻璃」，列表下方出现「文字颜色：白字 / 黑字」，默认选中黑字。
2. 点「白字」：岛内主文字与次要文字变白，控件面/描边为黑叠加（2026-11-29 用户反馈
   「像蒙了一层雾」后由白叠加改为黑叠加，见第三节修订），日期浮层恢复深底白字；
   点「黑字」：恢复深字 + 黑叠加 + 浅色浮层。两者都立即生效。
3. 关掉并重开设置窗口、重启应用，选择保持（`prefs.json` 有 `islandClearInk`）。
4. 第 4 张主题预览的桌布与示意字颜色跟随当前选择。
5. 切到另外三套主题时，岛的表现与改动前完全一致（不读或不使用该偏好）。
6. 白字版在深色背景下可读；黑字版在白色页面下可读（用户预览确认）。
7. `npm run typecheck`、`npm run build` 通过；`e2e-settings-shell` 通过。

## 六、不做什么

- 不做按背景亮度自动翻转（仍由用户手动选）。
- 不对另外三套主题开放文字颜色选择。
- 不改玻璃材质、模糊参数、字体、布局。
- 不做每个页面单独设色。

## 七、自检记录（2026-11-29）

**跑过的命令 [实测]**

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0 |
| `npm run build` | EXIT=0 |
| `node scripts/e2e-settings-shell.mjs` | **60 过 / 0 败**（含 S13 四张主题卡与切换链路） |

**CDP 实测**（端口 9321，真实 `prefs.json`）

- 默认（无该字段）→ `<html data-clear-ink="dark">`，`--ink-1` = `rgb(20,22,27)`，`--accent` = `rgb(10,108,240)`，`--bg-pop` = `rgba(251,251,254,.97)`，`--surface-1` = `rgba(0,0,0,.043)`。
- 写 `islandClearInk:'light'` → 岛当场变白字：`--ink-1` = `rgb(255,255,255)`，`--accent` = `rgb(91,157,255)`，`--bg-pop` = `rgba(22,24,30,.94)`，`--surface-1` = `rgba(255,255,255,.043)`；切回 dark 全部复原。
- 设置页选中「透明玻璃」时出现「透明玻璃的文字颜色 / 白字 / 黑字」一行，`aria-checked` 与当前值一致；点「白字」后设置页与岛两侧同步（岛属性变 light）。
- 第 4 张预览卡的 `data-ink` 随选择在 `dark` / `light` 间切换，桌布与示意字色对应变化。
- 持久化：写 `light` → 重启应用 → `data-clear-ink` 仍为 `light`、`--ink-1` 仍为白色；`prefs.json` 已落 `islandClearInk: "light"`。
- 另外三套主题取样（tokens 与改动前一致，且不受 `data-clear-ink` 影响）：B `--ink-1` `rgb(20,22,27)` + `--surface-1` 30% 白；A `#fff` + 深色浮层；C `#f5f5f7` + `#101012` 浮层。

**截图证据 [实测]**（`.tmp/`，不入库）
- `gc-light-ink.png`：白字版在深色背景下的组件网格
- `gc-settings-ink.png`：设置页默认黑字，出现文字颜色选择行
- `gc-settings-ink-light.png`：切到白字后，选择行与第 4 张预览同步变化

**2026-11-29 追加修订（用户预览后）**

用户反馈「白字版除了字色还像蒙了一层雾」。定位为白字版的控件面/描边原来是「加白」叠加，
在深色背景上等于又盖了一层白纱。已把白字版的 `--surface-*` / `--line*` / `--border-island` /
`--shadow-island` 改为与黑字版相同的黑叠加，只保留文字为白色；浮层、强调色、语义色不变。
重跑 `npm run typecheck`、`npm run build` EXIT=0；同一深色背景下截图
`gc-white-clean.png`（白字清透版）与 `gc-dark-same-bg.png`（黑字版）对比，卡片面与玻璃观感一致。

**没验证的范围**
- 白字版只截了组件网格，其它功能页未逐页看。
- 真实白色应用在岛背后的观感仍是用替换底图模拟，未真机切应用。
- 独立验收按工程规则随批做，尚未进行。
