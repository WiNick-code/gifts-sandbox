/** @type {import('tailwindcss').Config} */
// Стиль прототипа — дизайн-система демо-страниц песочницы (web/theme.css):
// utility-классы remap-ятся на роли токенов (--bg/--panel/--ink/--muted/--line/
// --accent/--ok/--plan/--off/--soft/--contract), поэтому смена палитры
// (data-palette на <html>) перекрашивает весь прототип целиком.
// text-white остаётся белым: он используется только поверх акцентных кнопок.
module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        // primary — через CSS-переменную палитры: у прототипа те же три гаммы,
        // что у песочницы (magenta/green/red, см. web/theme.css). default — magenta.
        primary: 'var(--palette-primary)',
        secondary: 'var(--muted)',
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
          200: 'color-mix(in srgb, var(--off) 25%, transparent)',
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
          200: 'color-mix(in srgb, var(--plan) 30%, transparent)',
          700: 'var(--plan)',
          800: 'var(--plan)',
        },
        blue: {
          50: 'color-mix(in srgb, var(--contract) 10%, transparent)',
          200: 'color-mix(in srgb, var(--contract) 25%, transparent)',
          500: 'var(--contract)',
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
