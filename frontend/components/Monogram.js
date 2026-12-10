// Заглушка фото товара — монограмма названия: фотографий в прототипе нет, а эмодзи-«камера»
// на тёмном фоне не читается. Та же заглушка — на статичной странице (web/catalog.html).
export const monogram = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();

// Подложка — сама монограмма не задаёт: в сетке товаров она с оттенком акцента (accent),
// в корзине — нейтральная. className — размер и скругление.
const TILE = {
  accent: 'bg-[color-mix(in_srgb,var(--accent)_10%,var(--track))]',
  neutral: 'bg-track',
};

export default function Monogram({ name, tone = 'neutral', className = '' }) {
  return (
    <span
      aria-hidden="true"
      className={'grid place-items-center flex-shrink-0 text-ink font-display font-bold select-none ' + TILE[tone] + ' ' + className}
    >
      {monogram(name)}
    </span>
  );
}
