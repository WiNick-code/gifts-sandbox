// Заказы и корзины без макета прототипа.
//
// При подтверждении заказа к строкам прикладывается слой нанесения: ссылка на файл
// макета (контентно-адресуемый объект внешнего модуля проверки) и полный отчёт проверки
// на момент заказа — заказ хранит макет вместе с результатами проверки. Метка
// needsLayoutRevision ставится заказу, оформленному через «Оформить заказ с доработкой
// макета»: вместе с ней в заказ уходит запись о согласии клиента с условиями доработки
// (revisionAgreement: версия условий и время согласия).
//
// Корзина без макета — корзина, сохранённая решением «Сохранить корзину без макета»:
// заказ не оформляется, состав и отчёты последней проверки остаются — клиент вернётся
// к ней, исправит макет и запустит проверку снова. Сценарий макетов при этом живёт
// в модуле (оттуда строка корзины знает, какой макет снят и что в нём исправить).
//
// Хранение файловое (backend/orders.json, gitignored); переезд в PostgreSQL — этап 1.

const fs = require('fs');
const path = require('path');

const SAVED_CART = 'saved_cart'; // kind записи «корзина без макета»

function makeOrderStore({ root }) {
  const ordersPath = path.join(root, 'backend', 'orders.json');
  fs.mkdirSync(path.dirname(ordersPath), { recursive: true });
  let orders = [];
  try { orders = JSON.parse(fs.readFileSync(ordersPath, 'utf8')); } catch { /* пусто — ок */ }
  const save = () => fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));

  // Заказы — только заказы: корзины без макета и черновики прежней версии в этот список не входят.
  const isOrder = (o) => o.kind !== SAVED_CART && o.status !== 'draft';

  const nextId = (prefix) => {
    const max = orders
      .filter((o) => typeof o.id === 'string' && o.id.startsWith(prefix + '-'))
      .reduce((m, o) => Math.max(m, Number(o.id.split('-')[1]) || 0), 1000);
    return `${prefix}-${max + 1}`;
  };

  return {
    nextId,
    create(order) {
      orders.push(order);
      save();
      return order;
    },
    get(id) {
      return orders.find((o) => o.id === id) ?? null;
    },
    listByCustomer(customerId) {
      return orders
        .filter((o) => o.customerId === customerId && isOrder(o))
        .sort((a, b) => String(b.fixedAt).localeCompare(String(a.fixedAt)));
    },

    // ---- корзины без макета ----
    // Одна запись на сценарий: повторное «сохранить без макета» обновляет ту же корзину.
    saveCart({ scenarioId, cartId, customerId, iteration, lines }) {
      const at = new Date().toISOString();
      let record = orders.find((o) => o.kind === SAVED_CART && o.scenarioId === scenarioId);
      if (!record) {
        record = { kind: SAVED_CART, id: nextId('CRT'), scenarioId, createdAt: at };
        orders.push(record);
      }
      Object.assign(record, { cartId, customerId, iteration, savedAt: at, lines });
      save();
      return record;
    },
    listSavedCarts(customerId) {
      return orders
        .filter((o) => o.kind === SAVED_CART && o.customerId === customerId)
        .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
    },
    getSavedCart(id) {
      return orders.find((o) => o.kind === SAVED_CART && o.id === id) ?? null;
    },
    // Сценарий завершён заказом — сохранённая корзина больше не нужна.
    discardSavedCarts(scenarioId) {
      const before = orders.length;
      orders = orders.filter((o) => !(o.kind === SAVED_CART && o.scenarioId === scenarioId));
      if (orders.length !== before) save();
      return before - orders.length;
    },
    discardSavedCart(id) {
      const before = orders.length;
      orders = orders.filter((o) => !(o.kind === SAVED_CART && o.id === id));
      if (orders.length !== before) save();
      return before - orders.length;
    },
  };
}

module.exports = { makeOrderStore };
