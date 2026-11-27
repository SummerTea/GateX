/**
 * Blueprint v6 官方色板与语义别名（只读参考色板）
 *
 * 来源（palantir/blueprint 官方仓库 + 官方文档 Colors 页）：
 * - 色板值：packages/colors/src/colors.ts（Gray scale / Core colors / Extended colors）
 * - 语义别名：packages/core/src/common/_color-aliases.scss（Variables > Color aliases 页）
 *
 * 用途：
 * - 本项目主题实际使用的颜色映射见 ./tokens.ts（palette / antdThemeTokens），
 *   其主色/语义色已与官方对齐；本文件为官方全量色板，供数据可视化、
 *   图表配色、扩展场景直接引用，避免再出现硬编码非官方色。
 */

/** 灰阶（官方 Gray scale：$black / $white + dark-gray、gray、light-gray 各 1~5） */
export const grayScale = {
  black: "#111418",
  white: "#ffffff",
  darkGray: {
    1: "#1c2127", // 主文字色（$pt-text-color）
    2: "#252a31",
    3: "#2f343c",
    4: "#383e47",
    5: "#404854",
  },
  gray: {
    1: "#5f6b7c", // 次要文字（$pt-text-color-muted）
    2: "#738091",
    3: "#8f99a8",
    4: "#abb3bf",
    5: "#c5cbd3",
  },
  lightGray: {
    1: "#d3d8de", // 边框（$pt-divider-black 系）
    2: "#dce0e5",
    3: "#e5e8eb",
    4: "#edeff2",
    5: "#f6f7f9", // 应用背景（$pt-app-background-color）
  },
} as const;

/** 核心色（官方 Core colors：blue/green/orange/red 各 1~5；0/6 档来自官方源码 colors.ts） */
export const coreColors = {
  blue: {
    0: "#11376b",
    1: "#184a90",
    2: "#215db0", // 链接色（$pt-link-color）
    3: "#2d72d2", // 主色（$pt-intent-primary）
    4: "#4c90f0",
    5: "#8abbff",
    6: "#99c4ff",
  },
  green: {
    0: "#0f3e25",
    1: "#165a36",
    2: "#1c6e42",
    3: "#238551", // 成功（$pt-intent-success）
    4: "#32a467",
    5: "#72ca9b",
  },
  orange: {
    0: "#5f380b",
    1: "#77450d",
    2: "#935610",
    3: "#c87619", // 警告（$pt-intent-warning）
    4: "#ec9a3c",
    5: "#fbb360",
  },
  red: {
    0: "#782326",
    1: "#8e292c",
    2: "#ac2f33",
    3: "#cd4246", // 危险（$pt-intent-danger）
    4: "#e76a6e",
    5: "#fa999c",
  },
} as const;

/** 扩展色（官方 Extended colors：数据可视化专用，非 UI 主色，不承诺 WCAG 对比度） */
export const extendedColors = {
  vermilion: { 1: "#96290d", 2: "#b83211", 3: "#d33d17", 4: "#eb6847", 5: "#ff9980" },
  rose: { 1: "#a82255", 2: "#c22762", 3: "#db2c6f", 4: "#f5498b", 5: "#ff66a1" },
  violet: { 1: "#5c255c", 2: "#7c327c", 3: "#9d3f9d", 4: "#bd6bbd", 5: "#d69fd6" },
  indigo: { 1: "#5642a6", 2: "#634dbf", 3: "#7961db", 4: "#9881f3", 5: "#bdadff" },
  cerulean: { 1: "#0c5174", 2: "#0f6894", 3: "#147eb3", 4: "#3fa6da", 5: "#68c1ee" },
  turquoise: { 1: "#004d46", 2: "#007067", 3: "#00a396", 4: "#13c9ba", 5: "#7ae1d8" },
  forest: { 1: "#1d7324", 2: "#238c2c", 3: "#29a634", 4: "#43bf4d", 5: "#62d96b" },
  lime: { 1: "#43501b", 2: "#5a701a", 3: "#8eb125", 4: "#b6d94c", 5: "#d4f17e" },
  gold: { 1: "#5c4405", 2: "#866103", 3: "#d1980b", 4: "#f0b726", 5: "#fbd065" },
  sepia: { 1: "#5e4123", 2: "#7a542e", 3: "#946638", 4: "#af855a", 5: "#d0b090" },
} as const;

/** 语义别名（官方 Color aliases：_color-aliases.scss，含浅色/深色两套） */
export const colorAliases = {
  // Intent 组件意图色 = 核心色 3 档
  intent: {
    primary: coreColors.blue[3],
    success: coreColors.green[3],
    warning: coreColors.orange[3],
    danger: coreColors.red[3],
  },
  // 应用背景（$pt-app-background-color 系）
  appBackground: grayScale.lightGray[5],
  darkAppBackground: grayScale.darkGray[1],
  appSecondaryBackground: grayScale.white,
  darkAppSecondaryBackground: grayScale.black,
  appElevatedBackground: grayScale.lightGray[4],
  darkAppElevatedBackground: grayScale.darkGray[2],
  // 文字（$pt-text-color 系）
  text: grayScale.darkGray[1],
  textMuted: grayScale.gray[1],
  textDisabled: "rgba(95, 107, 124, 0.6)",
  heading: grayScale.darkGray[1],
  link: coreColors.blue[2],
  darkText: grayScale.lightGray[5],
  darkTextMuted: grayScale.gray[4],
  darkTextDisabled: "rgba(171, 179, 191, 0.6)",
  darkHeading: grayScale.lightGray[5],
  darkLink: coreColors.blue[5],
  textSelection: "rgba(125, 188, 255, 0.6)", // #7dbcff 60%（官方源码注释值）
  // 焦点 / 轮廓（$pt-focus-indicator-color 系）
  focusIndicator: "rgba(33, 93, 176, 0.752)", // rgba(blue2, 0.752)，WCAG 2.2 最低对比度
  darkFocusIndicator: "rgba(138, 187, 255, 0.752)", // rgba(blue5, 0.752)
  outline: "rgba(45, 114, 210, 0.6)", // rgba(blue3, 0.6)
  // 图标（$pt-icon-color 系）
  icon: grayScale.gray[1],
  iconHover: grayScale.darkGray[1],
  iconDisabled: "rgba(95, 107, 124, 0.6)",
  iconSelected: coreColors.blue[3],
  darkIcon: grayScale.gray[4],
  darkIconHover: grayScale.lightGray[5],
  darkIconDisabled: "rgba(171, 179, 191, 0.6)",
  darkIconSelected: coreColors.blue[3],
  // 分割线（$pt-divider-* 系）
  dividerBlack: "rgba(17, 20, 24, 0.15)",
  dividerBlackMuted: "rgba(17, 20, 24, 0.1)",
  darkDividerBlack: "rgba(17, 20, 24, 0.4)",
  darkDividerWhite: "rgba(255, 255, 255, 0.2)",
  darkDividerWhiteMuted: "rgba(255, 255, 255, 0.1)",
  // 代码（$pt-code-* 系）
  codeText: grayScale.gray[1],
  darkCodeText: grayScale.gray[4],
  codeBackground: "rgba(255, 255, 255, 0.7)",
  darkCodeBackground: "rgba(17, 20, 24, 0.3)",
} as const;

export type GrayScale = typeof grayScale;
export type CoreColors = typeof coreColors;
export type ExtendedColors = typeof extendedColors;
export type ColorAliases = typeof colorAliases;
