/** @type {import('tailwindcss').Config} */
// Стиль прототипа — дизайн-система статичных страниц песочницы (web/theme.css):
// utility-классы remap-ятся на роли токенов (--bg/--panel/--ink/--muted/--line/
// --track/--accent/--ok/--plan/--off/--soft/--contract), поэтому смена палитры
// (data-palette на <html>) и системная светлая/тёмная тема перекрашивают весь прототип.
// Роли можно брать и напрямую: bg-panel, text-ink, border-line, bg-track, text-muted.
// text-white остаётся белым: он — только поверх тёмной ленты шапки; текст на акцентных
// кнопках — text-on-accent (в тёмной теме акцент светлый).
module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        primary: 'var(--palette-primary)',
        secondary: 'var(--muted)',
        bg: 'var(--bg)',
        panel: 'var(--panel)',
        ink: 'var(--ink)',
        muted: 'var(--muted)',
        line: 'var(--line)',
        track: 'var(--track)',
        band: 'var(--band)',
        accent: 'var(--accent)',
        contract: 'var(--contract)',
        soft: 'var(--soft)',
        ok: 'var(--ok)',
        plan: 'var(--plan)',
        off: 'var(--off)',
        'on-accent': 'var(--on-accent)',
        gray: {
          50: 'var(--bg)',
          100: 'var(--track)',
          200: 'var(--line)',
          300: 'var(--line)',
          400: 'var(--muted)',
          500: 'var(--muted)',
          600: 'var(--muted)',
          700: 'var(--ink)',
          800: 'var(--ink)',
          900: 'var(--ink)',
        },
        red: {
          50: 'color-mix(in srgb, var(--off) 10%, transparent)',
          100: 'color-mix(in srgb, var(--off) 10%, transparent)',
          200: 'color-mix(in srgb, var(--off) 25%, transparent)',
          300: 'color-mix(in srgb, var(--off) 35%, transparent)',
          500: 'var(--off)',
          600: 'var(--off)',
          700: 'var(--off)',
        },
        green: {
          50: 'color-mix(in srgb, var(--ok) 10%, transparent)',
          100: 'color-mix(in srgb, var(--ok) 15%, transparent)',
          200: 'color-mix(in srgb, var(--ok) 25%, transparent)',
          600: 'var(--ok)',
          700: 'var(--ok)',
        },
        yellow: {
          50: 'color-mix(in srgb, var(--plan) 12%, transparent)',
          100: 'color-mix(in srgb, var(--plan) 12%, transparent)',
          200: 'color-mix(in srgb, var(--plan) 30%, transparent)',
          600: 'var(--plan)',
          700: 'var(--plan)',
          800: 'var(--plan)',
        },
        orange: {
          50: 'color-mix(in srgb, var(--plan) 12%, transparent)',
          200: 'color-mix(in srgb, var(--plan) 40%, transparent)',
          700: 'var(--plan)',
          800: 'var(--plan)',
        },
        blue: {
          50: 'color-mix(in srgb, var(--contract) 10%, transparent)',
          100: 'color-mix(in srgb, var(--contract) 12%, transparent)',
          200: 'color-mix(in srgb, var(--contract) 25%, transparent)',
          700: 'var(--contract)',
        },
      },
      fontFamily: {
        sans: ['"Red Hat Text"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['"Red Hat Display"', '"Red Hat Text"', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
