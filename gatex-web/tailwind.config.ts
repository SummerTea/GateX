import type { Config } from 'tailwindcss'
import { palette, fontScale } from './src/theme/tokens'

const fs = (k: keyof typeof fontScale): [string, { lineHeight: string }] => [
  `${fontScale[k].size}px`,
  { lineHeight: `${fontScale[k].lineHeight}px` }
]

export default {
  content: ['./index.html', './src/**/*.{vue,ts}'],
  darkMode: 'class',
  theme: {
    // 覆盖而非扩展：默认调色板（gray/blue/teal…）不可用，避免遗留上游样式
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',
      white: '#ffffff',
      black: '#000000',
      brand: palette.primary,
      info: palette.info,
      ink: palette.neutral,
      success: palette.success,
      warning: palette.warning,
      danger: palette.danger,
      border: 'var(--border)',
      'border-strong': 'var(--border-primary)',
      canvas: 'var(--bg)',
      'canvas-hover': 'var(--bg-hover)',
      surface: 'var(--surface)',
      'surface-2': 'var(--surface-2)',
      fg: 'var(--text)',
      'fg-muted': 'var(--text-muted)',
      icon: 'var(--icon)'
    },
    extend: {
      borderRadius: {
        sm: '2px',
        DEFAULT: '4px',
        md: '4px',
        lg: '6px',
        xl: '4px',
        '2xl': '4px',
        '3xl': '4px',
        full: '9999px'
      },
      fontSize: {
        caption: fs('caption'),
        body: fs('body'),
        emphasis: fs('emphasis')
      },
      boxShadow: {
        card: '0 1px 2px 0 rgb(27 33 39 / 0.04)',
        modal: '0 6px 16px rgb(17 20 24 / 0.08)'
      },
      fontFamily: {
        // AIStack 同一字体栈（不加载网络字体：未装 Inter 时落到 PingFang SC / 微软雅黑）
        sans: ['"Inter"', '"PingFang SC"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Menlo"', 'monospace']
      },
      spacing: {
        sidebar: '240px',
        // The logo row of the sidebar (AIStack: h-[54px]).
        'sidebar-logo': '54px',
        // The icon-only sidebar of a collapsed shell.
        'sidebar-rail': '64px',
        // The height of the top bar AND of the logo row of the sidebar: one token, so their bottom borders are one line.
        topbar: '48px',
        'ctl-sm': '24px',
        ctl: '30px',
        'ctl-lg': '40px',
        th: '36px',
        tr: '48px'
      },
      width: {
        'drawer-sm': '400px',
        drawer: '600px',
        'drawer-lg': '960px',
        'modal-sm': '400px',
        modal: '520px',
        'modal-lg': '720px'
      }
    }
  },
  plugins: []
} satisfies Config
