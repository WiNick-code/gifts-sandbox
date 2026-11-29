import { createContext, useContext, useState, useEffect } from 'react';

const CartContext = createContext(null);

export function CartProvider({ children }) {
  const [cart, setCart] = useState([]);
  const [isLoaded, setIsLoaded] = useState(false);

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
  const totalAmount = cart.reduce((s, i) => s + (Number(i.line_total) || 0), 0);

  return (
    <CartContext.Provider
      value={{ cart, addToCart, removeFromCart, clearCart, totalPositions, totalQuantity, totalAmount, isLoaded }}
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