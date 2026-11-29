import Link from 'next/link';
import { useState, useEffect } from 'react';
import Header from '../components/Header';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';

// Расценка корзины приходит с бэкенда (движок условий): договор, акции, объяснения.
// Нанесение остаётся за калькулятором и складывается с товарной частью здесь же.
export default function CartPage() {
  const {
    cart, removeFromCart, clearCart, totalPositions, totalQuantity, isLoaded,
    priced, isPricing, priceError, priceCart,
    goodsTotal, printTotal, totalAmount, savings, warnings,
  } = useCart();
  const { customerId, isLoaded: customersLoaded } = useCustomer();
  const [order, setOrder] = useState(null);
  const [launchError, setLaunchError] = useState(null);

  useEffect(() => {
    if (isLoaded && customersLoaded) priceCart(customerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, customersLoaded, customerId, cart.length]);

  const handleLaunch = async () => {
    setLaunchError(null);
    try {
      const res = await fetch(
        (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/order/launch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerId,
            lines: cart.map((i) => ({ sku: i.product_id, qty: i.quantity })),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.reason || data.error || 'HTTP ' + res.status);
      setOrder(data);
    } catch (e) {
      setLaunchError(e.message);
    }
  };

  // Цены товара строки — из ответа движка, по product_id
  const pricedLine = (item) =>
    priced?.lines?.find((l) => String(l.product_id) === String(item.product_id)) || null;

  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');

  if (!isLoaded) {
    return <div className="min-h-screen flex items-center justify-center text-gray-600">Загрузка корзины...</div>;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title={'Корзина' + (totalPositions > 0 ? ' (' + totalPositions + ' поз.)' : '')}
        backHref="/"
        backLabel="← В каталог"
      />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {cart.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-xl text-gray-600 mb-4">Корзина пуста</p>
            <Link href="/" className="text-primary hover:underline">Перейти в каталог</Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

            <div className="lg:col-span-2 space-y-4">
              {cart.map((item) => {
                const pl = pricedLine(item);
                const applied = pl?.applied;
                return (
                <div key={item.cartItemId} className="bg-white p-6 rounded-xl shadow-sm border border-gray-200 flex flex-col sm:flex-row gap-6">
                  <div className="w-full sm:w-32 h-32 bg-gray-100 rounded-lg flex items-center justify-center flex-shrink-0">
                    <span className="text-gray-400 text-4xl">📷</span>
                  </div>

                  <div className="flex-1">
                    <Link href={'/product/' + item.product_id} className="text-lg font-bold text-gray-900 hover:text-primary">
                      {item.product_name}
                    </Link>
                    <p className="text-sm text-gray-600 mt-1">
                      Нанесение: <span className="font-medium">{item.print_method_name}</span>
                    </p>
                    <p className="text-sm text-gray-600">
                      Тираж: <span className="font-medium">{item.quantity} шт.</span>
                    </p>
                    <p className="text-sm text-gray-600">
                      Срок: <span className="font-medium">{item.production_days} раб. дней</span>
                    </p>

                    {/* Цена товара — движок: применённое условие и объяснение */}
                    {pl && (
                      <div className="mt-2 text-xs text-gray-600 space-y-1">
                        <div>
                          Товары: <span className="font-medium">{fmt(pl.total)} ₽</span>
                          {' '}({fmt(pl.unitPrice)} ₽/шт.
                          {pl.unitPrice < pl.listPrice && (
                            <span className="text-green-700"> — по прайсу {fmt(pl.listPrice)} ₽</span>
                          )})
                        </div>
                        {applied && applied.source !== 'list' && (
                          <div>
                            <span className={'inline-block px-2 py-0.5 rounded-full text-xs font-semibold ' +
                              (applied.source === 'promo'
                                ? 'bg-[var(--palette-badge-promo-bg)] text-[var(--palette-badge-promo-text)]'
                                : 'bg-blue-100 text-blue-700')}>
                              {applied.source === 'promo' ? 'Акция' : 'Договор'}
                            </span>{' '}
                            {applied.title}
                          </div>
                        )}
                        {pl.candidates
                          .filter((c) => c.status === 'not_eligible')
                          .map((c) => <div key={c.termId} className="text-gray-500">💡 {c.reason}</div>)}
                      </div>
                    )}

                    <div className="text-xs text-gray-500 mt-2 space-y-0.5">
                      <div>Нанесение: {fmt(item.print_total)} ₽</div>
                    </div>

                    {item.mockup_status === 'valid' ? (
                      <p className="text-xs text-green-700 mt-2 font-medium">✅ Макет прошел проверку</p>
                    ) : (
                      <p className="text-xs text-red-600 mt-2 font-medium">⚠️ Требуется проверка макета технологом</p>
                    )}
                  </div>

                  <div className="flex flex-row sm:flex-col justify-between sm:justify-center items-center sm:items-end min-w-[130px]">
                    <div className="text-xl font-bold text-primary">
                      {fmt((pl ? pl.total : 0) + Number(item.print_total))} ₽
                    </div>
                    <button
                      onClick={() => removeFromCart(item.cartItemId)}
                      className="text-sm text-red-600 hover:underline mt-2"
                    >
                      Удалить
                    </button>
                  </div>
                </div>
                );
              })}

              <button onClick={clearCart} className="text-sm text-gray-500 hover:text-gray-700 underline">
                Очистить корзину
              </button>
            </div>

            <div className="lg:col-span-1">
              <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200 sticky top-4">
                <h2 className="text-xl font-bold text-gray-900 mb-4">Ваш заказ</h2>
                <div className="space-y-3 mb-6">
                  <div className="flex justify-between text-gray-600">
                    <span>Позиций:</span>
                    <span>{totalPositions}</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Всего изделий:</span>
                    <span>{totalQuantity} шт.</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Товары:</span>
                    <span>{fmt(goodsTotal)} ₽</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Нанесение:</span>
                    <span>{fmt(printTotal)} ₽</span>
                  </div>
                  {savings > 0 && (
                    <div className="flex justify-between text-green-700">
                      <span>Выгода клиента:</span>
                      <span>−{fmt(savings)} ₽</span>
                    </div>
                  )}
                  {warnings.map((w, idx) => (
                    <div key={idx} className="bg-yellow-50 text-yellow-800 px-3 py-2 rounded-lg text-xs border border-yellow-200">
                      ⚠️ {w}
                    </div>
                  ))}
                  {isPricing && <p className="text-xs text-gray-500">Пересчитываем цены…</p>}
                  {priceError && (
                    <p className="text-xs text-red-600">Ошибка расценки: {priceError}. Цены могут быть неточными.</p>
                  )}
                  {!customerId && (
                    <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                      Выберите клиента в шапке — договор и акции применяются к ценам.
                    </p>
                  )}
                  <div className="flex justify-between text-2xl font-bold text-gray-900 pt-4 border-t border-gray-200">
                    <span>Итого:</span>
                    <span className="text-primary">{fmt(totalAmount)} ₽</span>
                  </div>
                </div>

                <button
                  onClick={handleLaunch}
                  disabled={!customerId || !priced || isPricing}
                  className={'w-full py-3 font-medium rounded-lg text-white transition-colors ' +
                    (customerId && priced && !isPricing ? 'bg-primary hover:bg-[var(--palette-primary-hover)]' : 'bg-gray-300 cursor-not-allowed')}
                >
                  Запустить заказ
                </button>

                {order && (
                  <div className="mt-4 text-sm space-y-1">
                    <p className="font-medium text-gray-900">
                      {order.status === 'launched' ? '✅ Заказ запущен' : '⏳ ' + order.reason}
                    </p>
                    <p className="text-xs text-gray-500">
                      Цены зафиксированы {order.fixedAt}: {fmt(order.total)} ₽. Дальше условия не изменят заказ.
                    </p>
                  </div>
                )}
                {launchError && <p className="mt-3 text-xs text-red-600">{launchError}</p>}

                <p className="text-xs text-gray-500 mt-4 text-center">
                  Макеты будут переданы на проверку технологам «Проект 111».
                </p>
              </div>
            </div>

          </div>
        )}
      </main>
    </div>
  );
}
