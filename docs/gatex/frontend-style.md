# gatex-web 前端样式规范（对齐 AIStack）

gatex-web 的界面按 AIStack 前端（Next.js + antd 5 + Tailwind）还原。GateX 不引入 antd 与 React，
外观由同一套 design tokens 驱动。本文说明令牌从哪来、页面怎么用、怎么防止跑偏。

## 1. 令牌：单一来源

| 文件 | 内容 | 能否手改 |
|---|---|---|
| `gatex-web/src/theme/tokens.ts` | AIStack `frontend/src/theme/tokens.ts` 逐字副本：palette、fontScale、borderTokens、antdThemeTokens、antdComponentTokens | 否，与 AIStack 同步时整文件覆盖 |
| `gatex-web/src/theme/blueprint-colors.ts` | AIStack 同名文件副本（Blueprint 官方色板，参考用） | 否 |
| `gatex-web/src/theme/antdDerived.ts` | antd 用默认算法从 antdThemeTokens 算出的全局 token（hover / active / disabled / fill / 投影等 AIStack 实际渲染值） | 否，用脚本生成 |
| `gatex-web/src/theme/cssVariables.ts` | 把上面三者（加 AIStack `globals.css` 的 `:root`）映射成 CSS 变量 | 是，新增变量在这里加 |

`tailwind.config.ts` 用 `tailwindColors` 生成色阶类（brand / info / ink / success / warning / danger），
并把 `cssVariables` 注入 `:root`。组件样式只读 `var(--…)`：

- 全局：`--bg` `--surface` `--border` `--text` `--text-muted` `--icon` …（AIStack globals.css）
- antd 全局：`--color-primary(-hover/-active/-bg)` `--color-error-hover` `--color-text-secondary/-tertiary/-disabled`
  `--color-bg-mask` `--control-height(-sm/-lg)` `--border-radius(-sm/-lg)` `--font-size(-sm/-lg)` `--box-shadow-secondary` …
- antd 组件：`--btn-*` `--input-*` `--select-*` `--picker-*` `--switch-*` `--tabs-*` `--table-*` `--pagination-*`
  `--segmented-*` `--modal-*` `--drawer-*` `--menu-*` `--tag-*`

同步 AIStack 的令牌：

```bash
cp ../AIStack/frontend/src/theme/tokens.ts gatex-web/src/theme/tokens.ts   # 再补回文件头三行注释
node gatex-web/scripts/derive-antd-tokens.mjs ../AIStack/frontend
```

图标同理（modo-icon Duotone，MIT）：`node gatex-web/scripts/extract-modo-icons.mjs ../AIStack/frontend gatex-web/src/components/icons/modoDuotone.ts <名称…>`。

## 2. 页面怎么画（共享件与角色类）

先用 `components/base`、`components/house` 现有组件；需要直接写标记时用 `styles/components.css` 的角色类：

| 场景 | 用法 |
|---|---|
| 按钮 | `GxButton`（default / primary / danger / text / link / filled）；红边危险默认钮 `<GxButton danger>`；图标按钮 `gx-btn gx-btn-text gx-btn-icon-only` |
| 表格行操作 | AIStack DataTableActions：1–2 个操作全部做成小号默认钮；3 个及以上时显示 1 个，其余进 ⋮（`RowActions`）。破坏性的行内操作用 `danger`；详情用 `RowDetailButton`（眼睛图标文字钮，标签作提示）；不能执行的操作是禁用按钮，`title` 说原因 |
| 输入 | `GxInput` / `GxSelect` / `GxDateRangePicker`；裸 input 用 `gx-input`，组合框用 `gx-field` + `gx-field-input`。`GxInput type="number"` 带 antd InputNumber 的上下把手，`type="date"` 空值显示占位色 |
| 表单标签 | `gx-form-label`（必填 `*` 在前），帮助 `gx-form-help`，错误 `gx-form-error` |
| 复选 / 单选 | `gx-checkbox` / `gx-radio`，文字标签 `gx-check-label` |
| 卡片 | `gx-card` + `CardHeader`（`gx-card-title` 13px 半粗 + `gx-card-subtitle`） |
| 表格 | `GxDataTable`；小表用 `<table class="gx-table">`，外框 `gx-table-frame` |
| 提示框 | `gx-alert gx-alert-{info,success,warning,error}`；贴边横幅 `gx-alert-banner` |
| 链接 | `gx-link` 或 `GxButton variant="link"`（不加下划线） |
| 页签 | `PageHeader` 的 tabs（`gx-tabs` / `gx-tab`）；我的 / 团队 / 全平台 用 `ScopeTabs` |
| 空态 | 表格走 `GxDataTable` 默认；卡片和图表用 `GxEmpty` |
| 加载 | `GxSkeleton` / `gx-skeleton`（AIStack shimmer） |
| 筛选行 | `QueryFilter` + `QueryField`（无字段标题，名称进占位）；抽屉里的筛选也用它，放不下的字段进「更多」 |
| 403 / 404 | `views/errors/ErrorPage.vue`（AIStack `/forbidden`：不带外壳、灰底居中，路由 `layout: 'blank'`） |

## 3. 闸门

`src/theme/__tests__/styleGate.spec.ts` 随 `pnpm test` 运行，以下任一出现即失败：

- 模板、`<style>`、样式表里的色值字面量（`#…`、`rgb()`）；AIStack AuthShell 原样装饰除外
- 任意字号 `text-[Npx]`、任意颜色值 `bg-[#…]`
- Tailwind 默认色板（gray / blue / rose …）
- 没有 `gx-table` 的裸 `<table>`、没有 `gx-checkbox` 的复选框、`animate-pulse`
- 手写的语义色提示框、用状态色画的边框（状态放进图标或标签）、caption 字号的表单标签
- 带下划线的链接（虚线下划线的提示触发器除外）
- 读了未定义的 `var(--…)`
