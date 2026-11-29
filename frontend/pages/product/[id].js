import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Header from '../../components/Header';
import { useCart } from '../../context/CartContext';
import { useCustomer } from '../../context/CustomerContext';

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
  const [mockupType, setMockupType] = useState('good_pdf');

  const [calculation, setCalculation] = useState(null);
  const [isCalculating, setIsCalculating] = useState(false);

  // Цена товара — из движка (POST /api/cart/price на одну строку): зависит от клиента,
  // договора и акций, а не только от прайса. Нанесение — по-прежнему калькулятор.
  const [priced, setPriced] = useState(null);

  useEffect(() => {
    if (!id || loadingProduct) return;
    if (!customerId) { setPriced(null); return; }
    fetch((process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/cart/price', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId,
        lines: [{ sku: id, qty: Math.max(1, parseInt(quantity) || 1) }],
      }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
      .then((data) => setPriced(data && data.lines && data.lines[0] ? data.lines[0] : null))
      .catch(() => setPriced(null));
  }, [id, loadingProduct, customerId, quantity]);

  useEffect(() => {
    if (!id) return;
    fetch(process.env.NEXT_PUBLIC_API_URL + '/api/products/' + id)
      .then(res => res.json())
      .then(data => {
        setProduct(data);
        setLoadingProduct(false);
      })
      .catch(() => setLoadingProduct(false));
  }, [id]);

  useEffect(() => {
    if (!id || loadingProduct) return;

    const qty = Math.max(1, parseInt(quantity) || 1);
    const layoutData = mockupType === 'good_pdf'
      ? { file_format: 'pdf', dpi: 300, has_transparency: false, has_gradients: false, min_line_thickness_mm: 0.5, min_letter_height_mm: 3.0 }
      : { file_format: 'jpg', dpi: 150, has_transparency: true, has_gradients: true, min_line_thickness_mm: 0.2, min_letter_height_mm: 2.0 };

    const requestBody = {
      product_id: parseInt(id),
      print_method: printMethod,
      quantity: qty,
      colors: parseInt(colors) || 1,
      layout: layoutData
    };

    setIsCalculating(true);
    fetch('http://localhost:8000/api/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    })
      .then(res => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(data => {
        setCalculation(data);
        setIsCalculating(false);
      })
      .catch(err => {
        console.error('Ошибка расчета:', err);
        setCalculation(null);
        setIsCalculating(false);
      });
  }, [id, loadingProduct, printMethod, quantity, colors, mockupType]);

  if (loadingProduct) {
    return <div className="min-h-screen flex items-center justify-center text-gray-600">Загрузка товара...</div>;
  }
  if (!product || !product.id) {
    return <div className="min-h-screen flex items-center justify-center text-gray-600">Товар не найден</div>;
  }

  const isValid = calculation && calculation.layout_validation && calculation.layout_validation.is_valid;
  const errors = (calculation && calculation.layout_validation && calculation.layout_validation.errors) || [];
  const warnings = (calculation && calculation.layout_validation && calculation.layout_validation.warnings) || [];

  const qty = Math.max(1, parseInt(quantity) || 1);
  // Товары — по движку: договор/акция применены на бэкенде. Нанесение — калькулятор.
  const goodsTotal = priced ? Number(priced.total) : Number(product.price) * qty;
  const printTotal = calculation ? Number(calculation.total_price) : 0;
  const lineTotal = goodsTotal + printTotal;

  const colorsDisabled = printMethod === 'laser' || printMethod === 'dtf';

  const handleAddToCart = () => {
    addToCart({
      product_id: product.id,
      product_name: product.name,
      product_brand: product.brand,
      product_price: Number(product.price),
      print_method_code: printMethod,
      print_method_name: calculation.print_method_name,
      quantity: qty,
      colors: parseInt(colors) || 1,
      print_price_per_unit: calculation.price_per_unit,
      setup_fee: calculation.setup_fee,
      print_total: printTotal,
      goods_total: goodsTotal,
      line_total: lineTotal,
      production_days: calculation.production_days,
      mockup_status: mockupType === 'good_pdf' ? 'valid' : 'invalid'
    });
    router.push('/cart');
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header title={product.name} subtitle={product.brand} backHref="/" backLabel="← В каталог" />

      <main className="max-w-7xl mx-auto px-4 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12">

          <div>
            <div className="aspect-square bg-gray-200 rounded-xl flex items-center justify-center mb-6">
              <span className="text-gray-400 text-6xl">📷</span>
            </div>
            <p className="text-gray-600 mb-6">{product.description}</p>
            <div className="text-4xl font-bold text-primary">
              {Number(product.price).toLocaleString('ru-RU')} ₽
            </div>
            <div className="mt-2 text-sm text-gray-500">Цена за 1 шт. без нанесения</div>
            {priced && customerId && (
              <div className="mt-3 text-sm">
                {priced.unitPrice < priced.listPrice ? (
                  <p className="text-green-700 font-medium">
                    Ваша цена: {Number(priced.unitPrice).toLocaleString('ru-RU')} ₽/шт. — {priced.applied.title}
                  </p>
                ) : (
                  <p className="text-gray-500">
                    {customerId ? 'По вашим условиям цена без изменений.' : ''}
                  </p>
                )}
                {priced.candidates
                  .filter((c) => c.status === 'not_eligible')
                  .map((c) => (
                    <p key={c.termId} className="text-xs text-gray-500 mt-1">💡 {c.reason}</p>
                  ))}
              </div>
            )}
            {!customerId && (
              <p className="mt-3 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                Выберите клиента в шапке — для некоторых клиентов действуют договорные цены и акции.
              </p>
            )}
          </div>

          <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
            <h2 className="text-xl font-bold text-gray-900 mb-6">Расчет нанесения логотипа</h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Метод нанесения</label>
                <select
                  value={printMethod}
                  onChange={(e) => setPrintMethod(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary"
                >
                  <option value="silk">Шелкография (1 цвет)</option>
                  <option value="laser">Лазерная гравировка</option>
                  <option value="dtf">Печать DTF (полноцвет)</option>
                  <option value="embroidery">Вышивка</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Тираж (шт.)</label>
                  <input
                    type="number"
                    min="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Количество цветов</label>
                  <input
                    type="number"
                    min="1"
                    max="4"
                    value={colors}
                    onChange={(e) => setColors(e.target.value)}
                    disabled={colorsDisabled}
                    className={'w-full px-3 py-2 border border-gray-300 rounded-lg ' + (colorsDisabled ? 'bg-gray-100 text-gray-500' : 'focus:ring-2 focus:ring-primary')}
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-gray-200">
                <label className="block text-sm font-medium text-gray-700 mb-2">Проверка макета (демо-режим)</label>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="mockup" value="good_pdf" checked={mockupType === 'good_pdf'} onChange={(e) => setMockupType(e.target.value)} />
                    <span className="text-sm">✅ Идеальный PDF (в кривых, 300 dpi)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="mockup" value="bad_jpg" checked={mockupType === 'bad_jpg'} onChange={(e) => setMockupType(e.target.value)} />
                    <span className="text-sm">❌ Плохой JPG (градиенты, мелкие шрифты, 150 dpi)</span>
                  </label>
                </div>
              </div>

              {calculation && (
                <div className="space-y-2">
                  {errors.map((err, idx) => (
                    <div key={idx} className="bg-red-50 text-red-700 px-3 py-2 rounded-lg text-sm border border-red-200">
                      ⚠️ {err}
                    </div>
                  ))}
                  {warnings.map((warn, idx) => (
                    <div key={idx} className="bg-yellow-50 text-yellow-800 px-3 py-2 rounded-lg text-sm border border-yellow-200">
                      💡 {warn}
                    </div>
                  ))}
                </div>
              )}

              {isCalculating && <p className="text-sm text-gray-500">Считаем...</p>}

              {calculation && !isCalculating && (
                <div className="pt-6 border-t border-gray-200 space-y-2">
                  <div className="flex justify-between text-gray-600">
                    <span>Товары ({qty} шт.):</span>
                    <span>{goodsTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Нанесение ({calculation.price_per_unit} ₽/шт.):</span>
                    <span>{printTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>
                  {calculation.setup_fee > 0 && (
                    <div className="flex justify-between text-sm text-gray-500">
                      <span>в т.ч. приладка:</span>
                      <span>{calculation.setup_fee.toLocaleString('ru-RU')} ₽</span>
                    </div>
                  )}
                  <div className="flex justify-between text-gray-600">
                    <span>Срок производства:</span>
                    <span className="font-medium">{calculation.production_days} раб. дней</span>
                  </div>

                  <div className="flex justify-between items-center text-2xl font-bold text-gray-900 pt-4 border-t border-gray-200">
                    <span>Итого:</span>
                    <span className="text-primary">{lineTotal.toLocaleString('ru-RU')} ₽</span>
                  </div>

                  <button
                    disabled={!isValid}
                    onClick={handleAddToCart}
                    className={'w-full py-3 px-4 rounded-lg font-medium text-white transition-colors ' + (isValid ? 'bg-primary hover:bg-[var(--palette-primary-hover)]' : 'bg-gray-300 cursor-not-allowed')}
                  >
                    {isValid ? 'Добавить в корзину' : 'Исправьте макет для заказа'}
                  </button>
                </div>
              )}
            </div>
          </div>

        </div>
      </main>
    </div>
  );
}