import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Header from '../../components/Header';
import Monogram from '../../components/Monogram';
import { useCart } from '../../context/CartContext';
import { useCustomer } from '../../context/CustomerContext';
import { fetchProduct, priceLines, calculateImprint } from '../../lib/api';

// Карточка товара: метод нанесения, тираж, цвета — и цены.
// Проверка макета по техтребованиям происходит не здесь: клиент прикладывает PDF
// в корзине (или берёт из кабинета), и внешний модуль проверки макетов сверяет его
// с пресетом технологии строки. Здесь макет не нужен.
// Статичный двойник этой страницы и её вида — web/catalog.html (#/product/<id>).
export default function ProductPage() {
  const router = useRouter();
  const { id } = router.query;
  const { addToCart } = useCart();
  const { customerId } = useCustomer();

  const [product, setProduct] = useState(null);
  const [loadingProduct, setLoadingProduct] = useState(true);

  const [printMethod, setPrintMethod] = useState('silk');
  const [quantity, setQuantity] = useState(50);
  const [colors, setColors] = useState(1);

  const [calculation, setCalculation] = useState(null);
  const [isCalculating, setIsCalculating] = useState(false);

  // Цена товара — из движка (POST /api/cart/price на одну строку): зависит от клиента,
  // договора и акций, а не только от прайса. Нанесение — по-прежнему калькулятор.
  const [priced, setPriced] = useState(null);

  useEffect(() => {
    if (!id || loadingProduct) return;
    if (!customerId) { setPriced(null); return; }
    priceLines(customerId, [{ sku: id, qty: Math.max(1, parseInt(quantity) || 1) }])
      .then((data) => setPriced(data && data.lines && data.lines[0] ? data.lines[0] : null))
      .catch(() => setPriced(null));
  }, [id, loadingProduct, customerId, quantity]);

  useEffect(() => {
    if (!id) return;
    fetchProduct(id)
      .then(data => {
        setProduct(data);
        setLoadingProduct(false);
      })
      .catch(() => setLoadingProduct(false));
  }, [id]);

  useEffect(() => {
    if (!id || loadingProduct) return;

    const qty = Math.max(1, parseInt(quantity) || 1);

    setIsCalculating(true);
    calculateImprint({ productId: parseInt(id), method: printMethod, quantity: qty, colors: parseInt(colors) || 1 })
      .then(data => {
        setCalculation(data);
        setIsCalculating(false);
      })
      .catch(err => {
        console.error('Ошибка расчета:', err);
        setCalculation(null);
        setIsCalculating(false);
      });
  }, [id, loadingProduct, printMethod, quantity, colors]);

  if (loadingProduct) {
    return <div className="min-h-screen flex items-center justify-center text-muted">Загрузка товара...</div>;
  }
  if (!product || !product.id) {
    return <div className="min-h-screen flex items-center justify-center text-muted">Товар не найден</div>;
  }

  const qty = Math.max(1, parseInt(quantity) || 1);
  // Товары — по движку: договор/акция применены на бэкенде. Нанесение — калькулятор.
  const goodsTotal = priced ? Number(priced.total) : Number(product.price) * qty;
  const printTotal = calculation ? Number(calculation.total_price) : 0;
  const lineTotal = goodsTotal + printTotal;

  const colorsDisabled = printMethod === 'laser' || printMethod === 'dtf';
  const fieldClass = 'w-full px-3 py-2 border border-line rounded-lg bg-bg text-ink focus:ring-2 focus:ring-accent';

  const handleAddToCart = () => {
    addToCart({
      product_id: product.id,
      product_name: product.name,
      product_brand: product.brand,
      product_price: Number(product.price),
      print_method_code: printMethod,
      print_method_name: calculation ? calculation.print_method_name : printMethod,
      quantity: qty,
      colors: parseInt(colors) || 1,
      print_price_per_unit: calculation ? calculation.price_per_unit : 0,
      setup_fee: calculation ? calculation.setup_fee : 0,
      print_total: printTotal,
      goods_total: goodsTotal,
      line_total: lineTotal,
      production_days: calculation ? calculation.production_days : 0,
      presetId: null, // технологию (пресет техтребований) подберёт корзина по методу нанесения
    });
    router.push('/cart');
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header title={product.name} subtitle={product.brand} backHref="/" backLabel="← В каталог" />

      <main className="max-w-7xl mx-auto px-4 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-[5fr_4fr] gap-6 items-start">

          <div>
            <div className="h-[280px] rounded-2xl bg-track grid place-items-center mb-4" aria-hidden="true">
              <Monogram
                name={product.name}
                tone="accent"
                className="w-[120px] h-[120px] rounded-[26px] text-[34px]"
              />
            </div>
            <p className="text-muted mb-3">{product.description}</p>
            <div className="text-[34px] leading-tight font-display font-bold text-accent">
              {Number(product.price).toLocaleString('ru-RU')} ₽
            </div>
            <div className="mt-1 text-sm text-muted">Цена за 1 шт. без нанесения</div>
            {priced && customerId && (
              <div className="mt-3 text-sm">
                {priced.unitPrice < priced.listPrice ? (
                  <p className="text-ok font-semibold">
                    Ваша цена: {Number(priced.unitPrice).toLocaleString('ru-RU')} ₽/шт. — {priced.applied.title}
                  </p>
                ) : (
                  <p className="text-muted">
                    {customerId ? 'По вашим условиям цена без изменений.' : ''}
                  </p>
                )}
                {priced.candidates
                  .filter((c) => c.status === 'not_eligible')
                  .map((c) => (
                    <p key={c.termId} className="text-xs text-muted mt-1">💡 {c.reason}</p>
                  ))}
              </div>
            )}
            {!customerId && (
              <p className="mt-3 text-xs text-contract bg-soft border border-blue-200 rounded-lg px-3 py-2">
                Выберите клиента в шапке — для некоторых клиентов действуют договорные цены и акции.
              </p>
            )}
          </div>

          <div className="bg-panel p-[22px] rounded-2xl border border-line">
            <h2 className="text-xl font-display font-bold text-ink mb-4">Расчет нанесения логотипа</h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-muted mb-1" htmlFor="print-method">Метод нанесения</label>
                <select
                  id="print-method"
                  value={printMethod}
                  onChange={(e) => setPrintMethod(e.target.value)}
                  className={fieldClass}
                >
                  <option value="silk">Шелкография (1 цвет)</option>
                  <option value="laser">Лазерная гравировка</option>
                  <option value="dtf">Печать DTF (полноцвет)</option>
                  <option value="embroidery">Вышивка</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-muted mb-1" htmlFor="quantity">Тираж (шт.)</label>
                  <input
                    id="quantity"
                    type="number"
                    min="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className={fieldClass}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted mb-1" htmlFor="colors">Количество цветов</label>
                  <input
                    id="colors"
                    type="number"
                    min="1"
                    max="4"
                    value={colors}
                    onChange={(e) => setColors(e.target.value)}
                    disabled={colorsDisabled}
                    className={'w-full px-3 py-2 border border-line rounded-lg ' + (colorsDisabled ? 'bg-track text-muted' : 'bg-bg text-ink focus:ring-2 focus:ring-accent')}
                  />
                </div>
              </div>

              {isCalculating && <p className="text-sm text-muted">Считаем...</p>}

              {calculation && !isCalculating && (
                <div className="pt-4 border-t border-line space-y-1.5">
                  <div className="flex justify-between text-muted">
                    <span>Товары ({qty} шт.):</span>
                    <span className="font-semibold text-ink">{goodsTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>
                  <div className="flex justify-between text-muted">
                    <span>Нанесение ({calculation.price_per_unit} ₽/шт.):</span>
                    <span className="font-semibold text-ink">{printTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>
                  {calculation.setup_fee > 0 && (
                    <div className="flex justify-between text-xs text-muted">
                      <span>в т.ч. приладка:</span>
                      <span>{calculation.setup_fee.toLocaleString('ru-RU')} ₽</span>
                    </div>
                  )}
                  <div className="flex justify-between text-muted">
                    <span>Срок производства:</span>
                    <span className="font-medium text-ink">{calculation.production_days} раб. дней</span>
                  </div>

                  <div className="flex justify-between items-center text-[22px] font-display font-bold text-ink pt-3 mt-2 border-t border-line">
                    <span>Итого:</span>
                    <span className="text-accent">{lineTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>

                  <button
                    onClick={handleAddToCart}
                    className="w-full mt-2 py-3 px-4 rounded-lg font-semibold text-on-accent bg-primary hover:bg-[var(--palette-primary-hover)] transition-colors"
                  >
                    Добавить в корзину
                  </button>
                  <p className="text-xs text-muted text-center">
                    Макет нанесения приложите в корзине — там модуль проверки проверит его по техтребованиям.
                  </p>
                </div>
              )}
            </div>
          </div>

        </div>
      </main>
    </div>
  );
}
