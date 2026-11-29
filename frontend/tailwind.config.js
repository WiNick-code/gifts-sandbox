/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        // primary — через CSS-переменную палитры: у прототипа те же три гаммы,
        // что у песочницы (magenta/green/red, см. web/theme.css). Тёмная/светлая
        // настройки задаются data-palette на <html>; default — magenta.
        primary: 'var(--palette-primary)',
        secondary: '#6c757d',
      },
    },
  },
  plugins: [],
};
