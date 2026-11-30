# SPEC：通知免打扰（按应用过滤）

- 建立日期：2026-11-30
- 任务分支：`notify-filter`（基线 `quick-capture`）
- 代码提交：`ce1e28c`
- 来源：`docs/功能候选池.md` IDEA-07，用户 2026-11-30 选定「这些直接全部一起做」。
- **已被取代（2026-11-30）**：用户第二次预览后明确不要按应用分类（「要么通知要么不通知就行……别分了」），本 SPEC 的逐应用免打扰已由 `SPEC-preview-feedback-2` 整体改成全局「通知进岛」开关；`notifyMutedApps` 字段废弃。本文件仅作历史记录。

## 一、目标

设置里可以勾选「这些应用的通知不进岛」：被过滤的应用不再出现在通知页、不产生未读红点、不弹收起态横幅；其它应用照常。过滤按应用名（通知页显示的名字，如 `QQ`、`WeChat`）匹配。

## 二、修改范围

| 文件 | 改动 |
|---|---|
| `src/main/prefsStore.ts` | 偏好 `notifyMutedApps`：数组、去重、去空、限长；`load()` / `applyPatch()` 校验 |
| `src/main/notifyStore.ts` | 新增纯函数 `filterNotifyItems()`；`visibleItems()` 与横幅推送都跳过被过滤应用；新增 IPC `notify:apps` 返回可过滤的应用名（当前缓存中出现的 + 已配置的，去重排序） |
| `src/preload/index.ts` | `PrefsShape` 加 `notifyMutedApps`；暴露 `notifyApps()` |
| `src/renderer/src/settings/SettingsApp.tsx` | 「常规」新增「通知免打扰」卡片：逐应用开关，点选立即写偏好；没有可过滤应用时给空态说明 |
| `scripts/e2e-notify-filter.mjs`（新建） | e2e：设置卡片显示、开关写偏好、`notify:apps` 含已配置项 |
| `scripts/verify-notify-filter.mjs`（新建） | 离线验证 `filterNotifyItems()`：过滤匹配、大小写/前后空格不误伤、清空水位仍生效 |
| `docs/facts/数据规则.md`、`docs/facts/功能清单.md`、`docs/facts/用户角色与用户故事.md`、`docs/功能候选池.md`、`docs/状态.md` | 同步事实与状态 |

不改：不改 wpndatabase 读取逻辑；不改通知点击打开来源；不按通知内容/关键词过滤；不做免打扰时段。

## 三、预期行为

1. **设置入口**：设置 → 常规 → 「通知免打扰」卡片，列出当前读到的通知应用（按名称排序）；每个应用一行开关，打开 = 不进岛。已配置但当前没有新通知的应用也保留在列表里，方便取消。
2. **立即生效**：点开关立即写 `prefs.json.notifyMutedApps`，通知页重新拉取时即按新规则显示；无需重启。
3. **过滤范围**：通知页列表（`notify:list` / 刷新）、未读红点（`unreadCount`）、收起态横幅（`island:notify-arrived`）三处一致；被过滤的通知仍保留在系统通知库里，只是本应用不显示。
4. **匹配规则**：按通知条目里的应用短名精确匹配（区分大小写，存储与比较用同一个字符串）；不做模糊匹配，避免误伤同名前缀的应用。
5. **清除过滤**：关掉开关即从列表移除；`notifyMutedApps` 为空数组时等同于不过滤。
6. **清空/已读**：被过滤的通知不参与「清空」与「全部已读」的水位计算（它们本来就不在可见列表里）。
7. **边界**：偏好里非法值（非数组、非字符串元素）忽略；最多保留 100 个应用名；`notify:apps` 读不到通知库时仍返回已配置的列表。

## 四、必要依赖

无新增依赖。复用现有通知缓存、偏好存储与设置页卡片样式。

## 五、验收条件

| 编号 | 条件 |
|---|---|
| A1 | `npm run typecheck`、`npm run build` 均 EXIT=0 |
| A2 | 设置 → 常规出现「通知免打扰」卡片；已配置的应显示为开关打开 |
| A3 | 点开关立即写 `prefs.json.notifyMutedApps`，再点取消即移除 |
| A4 | 被过滤应用的通知不出现在 `notify:list`、不计入未读、不推横幅 |
| A5 | 未过滤应用不受影响；清空/全部已读行为不变 |
| A6 | 非法偏好值被忽略，最多保留 100 个 |
| A7 | `node scripts/verify-notify-filter.mjs`、`node scripts/e2e-notify-filter.mjs` 通过；`e2e-settings-shell`、`e2e-notify-clear` 回归通过 |

## 六、不做什么

- 不做按关键词/内容过滤。
- 不做免打扰时间段、不做「只允许白名单」模式。
- 不改通知页布局与点击行为。
- 不顺手改其它功能。

## 七、自检记录（2026-11-30，实现方）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | EXIT=0（node + web）[实测] |
| `npm run build` | EXIT=0 [实测] |
| `node scripts/verify-notify-filter.mjs` | `filterNotifyItems 判定 8/8 通过` [实测]：不清空/清空水位、精确匹配、大小写与空格不误伤、重复名单、水位+过滤叠加 |
| `node scripts/e2e-notify-filter.mjs` | `E2E NOTIFY-FILTER PASS`（N1–N4）[实测]：`notify:apps` 含配置项并排序；设置卡片回显已配置项；开关写偏好与重新配置回显；勾选真实应用后列表过滤且其它应用条数不变 |
| `node scripts/e2e-notify-clear.mjs` | PASS（7 过 / 0 败）[实测] |
| `node scripts/e2e-settings-shell.mjs` | PASS（60 过 / 0 败）[实测] |

**未验证的范围**：
- 真实「新通知到达时不弹横幅」：e2e 只能验证列表过滤与偏好落盘；横幅路径的免打扰分支未用真实通知触发（需要第三方应用在测试期间发通知）。
- 未读红点在真实新消息下的表现（`unreadCount` 复用同一个 `visibleItems()`，逻辑上一致）。
- 安装版：未打包、未安装（仍 0.6.10）。
- 通知应用名与设置列表的观感（长名单滚动、超长应用名）。

## 八、验收记录（2026-11-30）

**验收方**：独立验收会话（fresh context，未参与实现）。**对象提交**：`4669936`。**完整报告**：`.tmp/独立验收-0.6.11.md`。

> 本 SPEC 的逐应用免打扰已被 `SPEC-preview-feedback-2` 整体改为全局「通知进岛」开关，`notifyMutedApps` 已从源码删除。按验收指示，被取代的条件标「已被取代」，不判失败。

| 编号 | 结果 | 证据 |
|---|---|---|
| A1 | ✅ | typecheck/build EXIT=0 [实测] |
| A2 | 已被取代 | 改全局开关，见 SPEC-preview-feedback-2/3/4/5 |
| A3 | 已被取代 | `notifyMutedApps` 已删，改 `notifyInIsland` |
| A4 | 已被取代 | 全局关闭时列表空/未读 0/横幅不推 |
| A5 | 已被取代 | — |
| A6 | 已被取代 | 数组规范化已删 |
| A7 | ⚠️ | 脚本已重写为全局开关用例（N1–N4 PASS）；`e2e-settings-shell`、`e2e-notify-clear` 通过 [实测] |

**统计：A1 ✅；A2–A6 已被取代；A7 已被取代（新脚本通过）。结论：历史 SPEC 不单独判通过；全局开关行为在 SPEC-preview-feedback-2 验收通过。**
