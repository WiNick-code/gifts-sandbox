// Заказы и черновики прототипа.
//
// Черновик — корзина, сохранённая кнопкой «Исправить макет»: заказ не оформляется,
// но состав и отчёты проверки макетов сохраняются — клиент вернётся к нему позже.
// При подтверждении заказа к строкам прикладывается слой нанесения: ссылка на файл
// макета (контентно-адресуемый объект из uploads/) и полный отчёт проверки на момент
// заказа — заказ хранит файл вместе с результатами проверки. Метка needsLayoutRevision
// ставится заказу, оформленному через «Отправить на доработку»: карточка заказа в ЛК
// показывает метку «требуется доработка макета» и список несоответствующих параметров.
//
// Хранение файловое (backend/orders.json, gitignored); переезд в PostgreSQL — этап 1.

const fs = require('fs');
const path = require('path');

function makeOrderStore({ root }) {
  const ordersPath = path.join(root, 'backend', 'orders.json');
  fs.mkdirSync(path.dirname(ordersPath), { recursive: true });
  let orders = [];
  try { orders = JSON.parse(fs.readFileSync(ordersPath, 'utf8')); } catch { /* пусто — ок */ }
  const save = () => fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));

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
    listByCustomer(customerId) {
      return orders
        .filter((o) => o.customerId === customerId)
        .sort((a, b) => String(b.fixedAt).localeCompare(String(a.fixedAt)));
    },
  };
}

module.exports = { makeOrderStore };
