import { createContext, useContext, useState, useEffect, useCallback } from 'react';

const CartContext = createContext(null);

// Корзина хранит то, что выбрал пользователь (товар + нанесение + тираж).
// Коммерческая расценка (цены товаров, скидки, акции) приходит с бэкенда — движка
// условий (POST /api/cart/price): фронт не считает цены сам, он их только показывает.
export function CartProvider({ children }) {
  const [cart, setCart] = useState([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [priced, setPriced] = useState(null);
  const [isPricing, setIsPricing] = useState(false);
  const [priceError, setPriceError] = useState(null);

  // Читаем localStorage один раз, только в браузере (не на сервере)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('gifts_cart');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setCart(parsed);
      }
    } catch (e) {
      console.error('Не удалось прочитать корзину:', e);
    }
    setIsLoaded(true);
  }, []);

  // Сохраняем при каждом изменении, но только после загрузки
  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('gifts_cart', JSON.stringify(cart));
    } catch (e) {
      console.error('Не удалось сохранить корзину:', e);
    }
  }, [cart, isLoaded]);

  const addToCart = (item) => {
    const cartItemId =
      item.product_id + '_' + item.print_method_code + '_' + item.quantity + '_' + item.mockup_status;

    setCart((prev) => {
      const idx = prev.findIndex((i) => i.cartItemId === cartItemId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...item, cartItemId };
        return next;
      }
      return [...prev, { ...item, cartItemId }];
    });
  };

  const removeFromCart = (cartItemId) =>
    setCart((prev) => prev.filter((i) => i.cartItemId !== cartItemId));

  const clearCart = () => setCart([]);

  const totalPositions = cart.length;
  const totalQuantity = cart.reduce((s, i) => s + (Number(i.quantity) || 0), 0);

  // Расценка корзины движком: вызывается корзиной и карточкой товара при изменениях.
  const priceCart = useCallback(async (customerId) => {
    if (!customerId || !cart.length) {
      setPriced(null);
      setPriceError(null);
      return null;
    }
    setIsPricing(true);
    setPriceError(null);
    try {
      const res = await fetch(
        (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/cart/price',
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
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      setPriced(data);
      return data;
    } catch (e) {
      console.error('Ошибка расценки корзины:', e);
      setPriceError(e.message);
      setPriced(null);
      return null;
    } finally {
      setIsPricing(false);
    }
  }, [cart]);

  // Итог = товары по движку + нанесение по калькулятору.
  // goods_total движка приходит рублями уже посчитанным в копейках внутри — фронт не множит сам.
  const goodsTotal = priced ? priced.total : 0;
  const printTotal = cart.reduce((s, i) => s + (Number(i.print_total) || 0), 0);
  const totalAmount = goodsTotal + printTotal;

  // Выгода клиента и предупреждения — из движка (объяснение цены — его работа)
  const savings = priced ? priced.savings : 0;
  const warnings = priced ? priced.warnings : [];

  return (
    <CartContext.Provider
      value={{
        cart, addToCart, removeFromCart, clearCart, isLoaded,
        totalPositions, totalQuantity,
        priced, isPricing, priceError, priceCart,
        goodsTotal, printTotal, totalAmount, savings, warnings,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart должен использоваться внутри <CartProvider>. Проверьте pages/_app.js');
  }
  return ctx;
}
