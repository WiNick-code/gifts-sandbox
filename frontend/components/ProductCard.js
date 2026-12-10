import { useState } from 'react';
import Link from 'next/link';
import Monogram from './Monogram';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';
import { calculateImprint, priceLines } from '../lib/api';
import { safeHighlight } from '../lib/safe-mark';

// Карточка товара в сетке — страница товарной группы и результаты поиска. Из неё товар
// можно положить в корзину, не открывая карточку: технология, тираж и цвета — те, что
// карточка товара подставляет по умолчанию (шелкография, 50 шт., 1 цвет); в корзине их
// можно сменить. Цена нанесения — калькулятор, товаров — движок (как в карточке товара).
// Тот же вид и поведение — на статичной странице (web/catalog.html, productCard).
const QUICK_ADD = { method: 'silk', quantity: 50, colors: 1 };

export default function ProductCard({ product, withCategory = false }) {
  const { addToCart } = useCart();
  const { customerId } = useCustomer();
  const [added, setAdded] = useState(false);

  const id = product.id;
  const name = product.name || 'Без названия';
  const brand = product.brand || '';
  const category = product.category || '';
  const price = Number(product.price) || 0;
  const highlight = product.highlight || {};

  const quickAdd = async () => {
    const { method, quantity, colors } = QUICK_ADD;
    const calculation = await calculateImprint({ productId: id, method, quantity, colors });
    // цена товаров на момент добавления — движком, если выбран клиент (как в карточке товара)
    const priced = customerId
      ? await priceLines(customerId, [{ sku: id, qty: quantity }])
          .then((data) => (data && data.lines && data.lines[0] ? data.lines[0] : null))
          .catch(() => null)
      : null;
    const goodsTotal = priced ? Number(priced.total) : price * quantity;
    const printTotal = calculation ? Number(calculation.total_price) : 0;
    addToCart({
      product_id: id,
      product_name: name,
      product_brand: brand,
      product_price: price,
      print_method_code: method,
      print_method_name: calculation ? calculation.print_method_name : method,
      quantity,
      colors,
      print_price_per_unit: calculation ? calculation.price_per_unit : 0,
      setup_fee: calculation ? calculation.setup_fee : 0,
      print_total: printTotal,
      goods_total: goodsTotal,
      line_total: goodsTotal + printTotal,
      production_days: calculation ? calculation.production_days : 0,
      presetId: null, // технологию (пресет техтребований) подберёт корзина по методу нанесения
    });
    setAdded(true);
  };

  return (
    <div className="flex flex-col bg-panel border border-line rounded-2xl overflow-hidden transition-colors hover:border-contract">
      <Link
        href={'/product/' + id}
        className="aspect-square grid place-items-center bg-track"
        aria-label={name + ' — открыть карточку'}
      >
        <Monogram name={name} tone="accent" className="w-[84px] h-[84px] rounded-[18px] text-[22px]" />
      </Link>
      <div className="flex flex-col gap-1 px-4 pt-3.5 pb-4 flex-1">
        <Link href={'/product/' + id} className="font-semibold text-ink leading-snug hover:text-accent">
          {highlight.name && highlight.name[0]
            ? <span dangerouslySetInnerHTML={{ __html: safeHighlight(highlight.name[0]) }} />
            : name}
        </Link>
        {brand && (
          <p className="text-sm text-muted">
            {highlight.brand && highlight.brand[0]
              ? <span dangerouslySetInnerHTML={{ __html: safeHighlight(highlight.brand[0]) }} />
              : brand}
          </p>
        )}
        {withCategory && category && <p className="text-sm text-muted">{category}</p>}
        <p className="font-bold text-accent text-lg my-0.5">{price.toLocaleString('ru-RU')} ₽</p>
        {added ? (
          <Link
            href="/cart"
            className="self-start mt-auto inline-flex items-center min-h-[34px] px-2.5 rounded-lg text-sm font-semibold border border-[color-mix(in_srgb,var(--ok)_45%,transparent)] text-ok"
          >
            ✓ В корзине — перейти
          </Link>
        ) : (
          <button
            onClick={quickAdd}
            className="self-start mt-auto min-h-[34px] px-2.5 py-1 rounded-lg border border-line bg-panel text-sm font-semibold text-ink hover:border-contract transition-colors"
          >
            В корзину
          </button>
        )}
      </div>
    </div>
  );
}
