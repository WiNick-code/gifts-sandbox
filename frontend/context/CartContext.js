import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { priceLines } from '../lib/api';

const CartContext = createContext(null);
const CART_ID_KEY = 'gifts_cart_id';

// Корзина хранит то, что выбрал пользователь (товар + технология нанесения + тираж + цвета).
// Коммерческая расценка (цены товаров, скидки, акции) приходит с бэкенда — движка
// условий (POST /api/cart/price): фронт не считает цены сам, он их только показывает.
//
// Макеты нанесения — не здесь. Файл, его проверка и решение по несоответствиям живут
// во внешнем модуле проверки макетов (сценарий корзины), строка корзины ссылается на
// технологию пресетом (presetId). Корзина помнит только свой cartId: по нему модуль
// узнаёт корзину после перезагрузки страницы или на другом устройстве.
export function CartProvider({ children }) {
  const [cart, setCart] = useState([]);
  const [cartId, setCartId] = useState(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [priced, setPriced] = useState(null);
  const [isPricing, setIsPricing] = useState(false);
  const [priceError, setPriceError] = useState(null);

  // Читаем localStorage один раз, только в браузере (не на сервере).
  // Заодно нормализуем строки старого формата (без макета/цветов); идентификаторы строк
  // хранившиеся — сохраняем: по ним модуль макетов узнаёт строку и её макет.
  useEffect(() => {
    try {
      let id = localStorage.getItem(CART_ID_KEY);
      if (!id) {
        id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : 'cart-' + Date.now().toString(36);
        localStorage.setItem(CART_ID_KEY, id);
      }
      setCartId(id);
      const saved = localStorage.getItem('gifts_cart');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const taken = new Set();
          setCart(
            parsed.map((i) => {
              // mockup_status — прежний формат; layout — макет старого хранения, теперь он в модуле
              const { mockup_status, layout, colors, ...rest } = i;
              return {
                ...rest,
                colors: Number(colors) || 1,
                presetId: i.presetId ?? null,
                cartItemId: stableLineId(i, taken),
              };
            }),
          );
        }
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

  // Повторное добавление той же позиции (товар + метод + тираж + цвета) заменяет строку
  // на месте — с её идентификатором: макет строки в модуле к нему привязан.
  const addToCart = (item) => {
    const key = lineKey(item);
    setCart((prev) => {
      const idx = prev.findIndex((i) => lineKey(i) === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...item, cartItemId: prev[idx].cartItemId };
        return next;
      }
      return [...prev, { ...item, cartItemId: freshLineId(key, new Set(prev.map((i) => i.cartItemId))) }];
    });
  };

  // Правки строки на месте: смена технологии нанесения. Идентификатор не меняется.
  const updateItem = (cartItemId, patch) =>
    setCart((prev) => prev.map((i) => (i.cartItemId === cartItemId ? { ...i, ...patch } : i)));

  const removeFromCart = (cartItemId) =>
    setCart((prev) => prev.filter((i) => i.cartItemId !== cartItemId));

  const clearCart = () => setCart([]);

  // Вернуться к корзине, сохранённой без макета: состав — с бэкенда, идентификатор —
  // той корзины, чтобы модуль узнал её сценарий (снятые макеты и их отчёты).
  const replaceCart = (lines, savedCartId) => {
    const taken = new Set();
    const next = (Array.isArray(lines) ? lines : []).map((i) => ({
      ...i,
      colors: Number(i.colors) || 1,
      cartItemId: stableLineId(i, taken),
    }));
    if (savedCartId) {
      setCartId(savedCartId);
      try {
        localStorage.setItem(CART_ID_KEY, savedCartId);
      } catch (e) {
        console.error('Не удалось запомнить корзину:', e);
      }
    }
    setCart(next);
  };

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
      const data = await priceLines(customerId, cart.map((i) => ({ sku: i.product_id, qty: i.quantity })));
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
        cart, cartId, addToCart, updateItem, removeFromCart, clearCart, replaceCart, isLoaded,
        totalPositions, totalQuantity,
        priced, isPricing, priceError, priceCart,
        goodsTotal, printTotal, totalAmount, savings, warnings,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

// «Какая это позиция»: товар + метод нанесения + тираж + цвета. По этому ключу повторное
// добавление той же позиции заменяет строку, а не дублирует её.
function lineKey(item) {
  return [item.product_id, item.print_method_code, item.quantity, Number(item.colors) || 1].join('_');
}

// Новый идентификатор строки: ключ позиции, а если такой уже занят (эту позицию уже
// добавляли, потом сменили в ней технологию) — с порядковым номером.
function freshLineId(key, taken) {
  let id = key;
  for (let n = 2; taken.has(id); n += 1) id = key + '.' + n;
  return id;
}

// Идентификатор строки стабилен всю её жизнь: сценарий макетов в модуле узнаёт строку по нему,
// поэтому смена технологии в корзине и перезагрузка страницы его не меняют. Нет своего —
// выдаём новый и регистрируем в taken (защита от дублей).
function stableLineId(item, taken) {
  if (typeof item.cartItemId === 'string' && item.cartItemId && !taken.has(item.cartItemId)) {
    taken.add(item.cartItemId);
    return item.cartItemId;
  }
  const id = freshLineId(lineKey(item), taken);
  taken.add(id);
  return id;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart должен использоваться внутри <CartProvider>. Проверьте pages/_app.js');
  }
  return ctx;
}
