// 单一色板来源（Single Source of Truth）：Tailwind（tailwind.config.ts）从这里取值。
// 数据逐字取自 AIStack aistack-tcl/frontend/src/theme/tokens.ts（palette / fontScale）。

export const palette = {
  // 主色蓝（UI 规范 brand 色阶：Figma DuowenWork 色板按 Ant Design 1~10 规则生成，
  // 500 锚点 #2d72d2 与 Blueprint blue3 一致；色阶权威来源 = UI 设计系统规范）
  primary: {
    DEFAULT: "#2d72d2",
    50: "#f0f9ff",
    100: "#d9eeff",
    200: "#abd2f7",
    300: "#7cb2eb",
    400: "#5291de",
    500: "#2d72d2",
    600: "#1b52ab",
    700: "#0f3885",
    800: "#062059",
    900: "#020f2e",
    950: "#010817", // 暗色模式低透明度铺底
  },
  // info 与主色同源（500 锚定主色 #2d72d2，保持与 primary 一致）
  info: {
    DEFAULT: "#2d72d2",
    50: "#f0f9ff",
    100: "#d9eeff",
    200: "#abd2f7",
    300: "#7cb2eb",
    400: "#5291de",
    500: "#2d72d2",
    600: "#1b52ab",
    700: "#0f3885",
    800: "#062059",
    900: "#020f2e",
    950: "#010817", // 暗色模式低透明度铺底
  },
  // 成功（UI 规范 success 色阶，500 锚点 #238551）
  success: {
    DEFAULT: "#238551",
    50: "#e7f6ee",
    100: "#c0ead5",
    200: "#96dcba",
    300: "#6bcf9f",
    400: "#49bf87",
    500: "#238551",
    600: "#1d7045",
    700: "#165838",
    800: "#103b25",
    900: "#092417",
    950: "#04120b", // 暗色模式低透明度铺底
  },
  // 警告（UI 规范 warning 色阶，500 锚点 #c87619）
  warning: {
    DEFAULT: "#c87619",
    50: "#fcf8f2",
    100: "#f9f0e1",
    200: "#f0d9b4",
    300: "#e4c086",
    400: "#daa452",
    500: "#c87619",
    600: "#b76b16",
    700: "#915612",
    800: "#7a490e",
    900: "#4a2b09",
    950: "#251504", // 暗色模式低透明度铺底
  },
  // 危险（UI 规范 danger 色阶，500 锚点 #cd4246）
  danger: {
    DEFAULT: "#cd4246",
    50: "#fdf3f3",
    100: "#fae8e9",
    200: "#f4c6c8",
    300: "#ec9b9f",
    400: "#e1696e",
    500: "#cd4246",
    600: "#bb3c40",
    700: "#9a3236",
    800: "#81292d",
    900: "#4d191b",
    950: "#260c0d", // 暗色模式低透明度铺底
  },
  // 中性冷灰（UI 规范 ink 色阶，HUD 风格；950 与 Blueprint 官方一致）
  neutral: {
    0: "#ffffff",
    50: "#f6f7f9",
    100: "#edeff2",
    200: "#dfe3e8",
    300: "#c0c5cc",
    400: "#9da4ae",
    500: "#5f6b7c",
    600: "#4a5562",
    700: "#2c333f",
    800: "#1c2127",
    900: "#111418",
    950: "#0c0e12",
  },
};

// 字阶（单一来源）：数值供 antd token，Tailwind fontSize 由 tailwind.config.ts 从此映射。
// UI 决策：正文基准 13px，全项目最小字号 12px（不得低于 12）；向上 14 / 16 / 18 三档。
// caption=12 为辅助/徽章微文案下限档；emphasis=14 为正文上一档（强调正文）；16/18 沿用 Tailwind 默认 base/lg。
export const fontScale = {
  caption: { size: 12, lineHeight: 16 },
  body: { size: 13, lineHeight: 20 },
  emphasis: { size: 14, lineHeight: 20 },
} as const;
