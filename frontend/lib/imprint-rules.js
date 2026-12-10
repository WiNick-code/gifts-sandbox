// Цена нанесения — те же правила, что в сервисе калькулятора (calculator/main.py,
// PRINTING_RULES и формула /api/calculate). Копия нужна там, где сервиса нет:
// статичная демо-страница считает по ней в браузере, а прототип подставляет её,
// когда калькулятор недоступен. Тест engine/test/imprint-rules.test.ts сверяет
// таблицу и формулу с main.py — чтобы копии не разошлись.

export const IMPRINT_METHODS = ['silk', 'laser', 'dtf', 'embroidery'];

export const PRINTING_RULES = {
  silk: { name: 'Шелкография (1 цвет)', min_qty_for_free_setup: 100, base_price: 45.0, color_price: 15.0, setup_fee: 1500.0, days: 5 },
  laser: { name: 'Лазерная гравировка', min_qty_for_free_setup: 0, base_price: 120.0, color_price: 0.0, setup_fee: 0.0, days: 3 },
  dtf: { name: 'Печать DTF (полноцвет)', min_qty_for_free_setup: 50, base_price: 180.0, color_price: 0.0, setup_fee: 800.0, days: 4 },
  embroidery: { name: 'Вышивка', min_qty_for_free_setup: 30, base_price: 250.0, color_price: 30.0, setup_fee: 2000.0, days: 7 },
};

// Расчёт как в /api/calculate: цена за штуку — база + цена цвета × число цветов;
// приладка — только для тиража ниже порога; сумма — штуки × тираж + приладка.
// Сервис отвергает тираж меньше 1 и цвета вне 1–4 (422); здесь крайние значения
// приводятся к допустимым — формула та же.
export function calculateImprintLocal({ productId, method, quantity, colors }) {
  const rules = PRINTING_RULES[method];
  if (!rules) throw new Error('Неизвестный метод нанесения');
  const qty = Math.max(1, Math.round(Number(quantity) || 0));
  const n = Math.min(4, Math.max(1, Math.round(Number(colors) || 1)));
  const price_per_unit = rules.base_price + rules.color_price * n;
  const setup_fee = qty < rules.min_qty_for_free_setup ? rules.setup_fee : 0.0;
  return {
    product_id: productId,
    print_method_name: rules.name,
    quantity: qty,
    price_per_unit,
    total_price: price_per_unit * qty + setup_fee,
    setup_fee,
    production_days: rules.days,
    currency: 'RUB',
  };
}
