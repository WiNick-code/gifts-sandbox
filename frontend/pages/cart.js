import Link from 'next/link';
import Header from '../components/Header';
import { useCart } from '../context/CartContext';

export default function CartPage() {
  const { cart, removeFromCart, clearCart, totalPositions, totalQuantity, totalAmount, isLoaded } = useCart();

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
              {cart.map((item) => (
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
                    <div className="text-xs text-gray-500 mt-2 space-y-0.5">
                      <div>Товары: {Number(item.goods_total).toLocaleString('ru-RU')} ₽</div>
                      <div>Нанесение: {Number(item.print_total).toLocaleString('ru-RU')} ₽</div>
                    </div>
                    {item.mockup_status === 'valid' ? (
                      <p className="text-xs text-green-700 mt-2 font-medium">✅ Макет прошел проверку</p>
                    ) : (
                      <p className="text-xs text-red-600 mt-2 font-medium">⚠️ Требуется проверка макета технологом</p>
                    )}
                  </div>

                  <div className="flex flex-row sm:flex-col justify-between sm:justify-center items-center sm:items-end min-w-[130px]">
                    <div className="text-xl font-bold text-primary">
                      {Number(item.line_total).toLocaleString('ru-RU')} ₽
                    </div>
                    <button
                      onClick={() => removeFromCart(item.cartItemId)}
                      className="text-sm text-red-600 hover:underline mt-2"
                    >
                      Удалить
                    </button>
                  </div>
                </div>
              ))}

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
                  <div className="flex justify-between text-2xl font-bold text-gray-900 pt-4 border-t border-gray-200">
                    <span>Итого:</span>
                    <span className="text-primary">{totalAmount.toLocaleString('ru-RU')} ₽</span>
                  </div>
                </div>
                <button className="w-full py-3 bg-primary text-white font-medium rounded-lg hover:bg-blue-600 transition-colors">
                  Оформить заказ (демо)
                </button>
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