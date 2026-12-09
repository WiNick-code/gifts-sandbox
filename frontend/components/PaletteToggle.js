import { useState, useEffect } from 'react';

// Переключатель цветовой палитры прототипа — те же три гаммы, что у песочницы:
// пурпурная (magenta, по умолчанию), зелёная (green), красная (red).
// Выбор хранится в localStorage (gifts.palette) и применяется на всех страницах.
const KEY = 'gifts.palette';
const ORDER = ['magenta', 'green', 'red'];
const LABEL = { magenta: 'Пурпурная', green: 'Зелёная', red: 'Красная' };
const DOT = { magenta: '#e0115f', green: '#00875a', red: '#c81e1e' };

export default function PaletteToggle() {
  const [palette, setPalette] = useState('magenta');

  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (saved && ORDER.includes(saved)) {
      document.documentElement.dataset.palette = saved;
      setPalette(saved);
    } else {
      document.documentElement.dataset.palette = 'magenta';
    }
  }, []);

  const next = () => {
    const nextName = ORDER[(ORDER.indexOf(palette) + 1) % ORDER.length];
    document.documentElement.dataset.palette = nextName;
    localStorage.setItem(KEY, nextName);
    setPalette(nextName);
  };

  return (
    <button
      onClick={next}
      title={`Палитра: ${LABEL[palette]} — нажмите для переключения`}
      // Чип как на демо-страницах песочницы: живёт на тёмной ленте шапки
      className="flex items-center gap-1.5 px-3 py-2 border border-white/30 rounded-lg text-sm text-white/85 hover:border-white/60 transition-colors"
    >
      <span
        className="inline-block w-3 h-3 rounded-full"
        style={{ backgroundColor: DOT[palette] }}
        aria-hidden="true"
      />
      <span className="hidden md:inline">{LABEL[palette]}</span>
    </button>
  );
}
