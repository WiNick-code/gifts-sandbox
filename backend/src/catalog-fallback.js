// Каталог и поиск без внешних сервисов — для локального запуска прототипа без Docker.
//
// Источник — тот же каталог, что у движка коммерческих условий (engine.catalog.products):
// с БД это строки таблицы products, без БД — seed/prototype-products.json, сгенерированный
// из init.sql, поэтому данные совпадают. Форма строк — как у запроса к таблице products,
// фронт источник не различает. Поиск — по подстроке в памяти вместо Elasticsearch:
// без нечёткого поиска и морфологии, для сорока товаров прототипа достаточно.

// Вес поля при ранжировании — как boosts поискового запроса Elasticsearch (название 3, бренд 2).
const WEIGHTS = { name: 3, brand: 2, category: 1, description: 1 };

const norm = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// Каталог движка → строки, как их вернул бы запрос к таблице products.
function toRows(products, idBySku) {
  const rows = [];
  for (const [sku, p] of products) {
    rows.push({
      id: idBySku.get(sku) ?? null,
      sku,
      name: p.name,
      description: p.description ?? null,
      category: p.category,
      brand: p.attributes?.['Бренд'] ?? null,
      price: p.listPrice,
      cost: p.cost,
      image_url: p.attributes?.['Картинка'] ?? null,
      in_stock: true,
    });
  }
  return rows.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

// Порядок товарных групп — один и тот же у всех источников: сортировка БД зависит от collation
// сервера (на macOS она лингвистическая, в Alpine — побайтовая), поэтому список из БД
// сервер сортирует этим же сравнением (server.js, /api/categories).
const byName = (a, b) => a.localeCompare(b, 'ru');

const listCategories = (rows) =>
  [...new Set(rows.map((r) => r.category).filter(Boolean))].sort(byName);

// Как у запроса к БД: по умолчанию 20 строк, начиная с offset.
function listProducts(rows, { category, limit, offset } = {}) {
  const filtered = category ? rows.filter((r) => r.category === category) : rows;
  const from = Number(offset) || 0;
  const count = Number(limit) || 20;
  return filtered.slice(from, from + count);
}

const productById = (rows, id) => rows.find((r) => String(r.id) === String(id)) ?? null;

// Терм как регулярка: спецсимволы экранированы, «е» ловит и «ё», регистр не важен.
const termSource = (t) =>
  [...t].map((ch) => (ch === 'е' ? '[её]' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');

// Все вхождения термов — в <mark>. Текст вне совпадений экранируется как HTML: фронт
// вставляет подсветку через dangerouslySetInnerHTML.
function markAll(text, terms) {
  const re = new RegExp(terms.map(termSource).join('|'), 'gi');
  let out = '';
  let last = 0;
  for (const m of String(text).matchAll(re)) {
    out += escapeHtml(text.slice(last, m.index)) + '<mark>' + escapeHtml(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

// Поиск: запрос режется на термы; товар подходит, если каждый терм нашёлся хотя бы в одном
// поле. Совпадение с началом поля весит больше. Ответ — той же формы, что у Elasticsearch.
function search(rows, q) {
  const terms = [...new Set(norm(q).trim().split(/\s+/).filter(Boolean))];
  if (!terms.length) return { results: [], total: 0 };
  const hits = [];
  for (const row of rows) {
    const termHit = terms.map(() => false);
    let score = 0;
    const highlight = {};
    for (const [field, weight] of Object.entries(WEIGHTS)) {
      const text = String(row[field] ?? '');
      const n = norm(text);
      let fieldHits = 0;
      terms.forEach((t, i) => {
        const at = n.indexOf(t);
        if (at < 0) return;
        termHit[i] = true;
        fieldHits++;
        score += weight + (at === 0 ? 2 : 0);
      });
      if (fieldHits) highlight[field] = [markAll(text, terms)];
    }
    if (!termHit.every(Boolean)) continue;
    hits.push({
      score,
      hit: { id: row.id, name: row.name, description: row.description, category: row.category, brand: row.brand, price: row.price },
      highlight,
    });
  }
  hits.sort((a, b) => b.score - a.score || (a.hit.id ?? 0) - (b.hit.id ?? 0));
  return { results: hits.map((h) => ({ ...h.hit, highlight: h.highlight })), total: hits.length };
}

// Подсказки в строке поиска: начало названия важнее вхождения, бренд и категория — легче.
function autocomplete(rows, q, size = 5) {
  const t = norm(q).trim();
  if (t.length < 2) return [];
  const scored = rows
    .map((row) => {
      const name = norm(row.name);
      const brand = norm(row.brand);
      const category = norm(row.category);
      let score = 0;
      if (name.startsWith(t)) score += 6;
      else if (name.includes(t)) score += 3;
      if (brand.startsWith(t)) score += 4;
      else if (brand.includes(t)) score += 2;
      if (category.includes(t)) score += 1;
      return { row, score };
    })
    .filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score || (a.row.id ?? 0) - (b.row.id ?? 0));
  return scored.slice(0, size).map(({ row }) => ({ id: row.id, name: row.name, category: row.category, brand: row.brand }));
}

module.exports = { toRows, byName, listCategories, listProducts, productById, search, autocomplete };
