// Расценка строки корзины движком (POST /api/cart/price): движок отвечает строками в том
// порядке, в каком их отправили, — строка корзины узнаёт свою по месту. Искать только по
// товару нельзя: один товар может лежать двумя строками с разным тиражом (50 шт. из сетки
// и 100 шт. из карточки), и второй строке доставалась сумма первой. Если на месте оказалась
// не та строка (корзина изменилась, а расценка ещё прежняя) — расценки у строки нет.
// Тот же код работает в корзине сайта (pages/cart.js) и на статичной странице
// (web/catalog.html, встраивается при сборке).
export function pricedLineAt(priced, index, item) {
  const line = priced?.lines?.[index];
  if (!line) return null;
  const sameProduct = String(line.product_id) === String(item.product_id);
  return sameProduct && Number(line.qty) === Number(item.quantity) ? line : null;
}
