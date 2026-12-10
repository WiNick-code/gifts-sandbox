// Клиент API сайта для страниц фронтенда: единственный модуль, откуда браузер ходит
// на бэкенд (API) и калькулятор нанесения (CALC). Адреса задаются окружением сборки
// (NEXT_PUBLIC_API_URL, NEXT_PUBLIC_CALCULATOR_URL); при загрузке модуля каждый адрес
// разбирается и проверяется: протокол http(s), без учётных данных в URL — что-то другое
// означает ошибку конфигурации, и запросы не уходят на непонятный адрес. Запрос всегда
// строится как new URL(относительный путь, проверенный origin).
//
// Ошибка — Error с полями status и code: по коду страницы действуют (например,
// terms-mismatch — условия доработки изменились, согласие нужно взять заново).
import { calculateImprintLocal } from './imprint-rules';

const httpOrigin = (value, fallback, what) => {
  let url;
  try {
    url = new URL(value || fallback);
  } catch {
    throw new Error(what + ': некорректный адрес — ' + String(value));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(what + ': только http(s), получилось — ' + url.protocol);
  }
  if (url.username || url.password) {
    throw new Error(what + ': учётные данные в адресе не принимаются');
  }
  return url.origin;
};

export const API = httpOrigin(process.env.NEXT_PUBLIC_API_URL, 'http://localhost:3001', 'адрес бэкенда');
export const CALC = httpOrigin(process.env.NEXT_PUBLIC_CALCULATOR_URL, 'http://localhost:8000', 'адрес калькулятора');

// Путь запроса всегда относительный и всегда внутри /api/ — с любого origin, кроме
// origin бэкенда, страница данных не запросит.
const SAFE_PATH = /^\/api\/[A-Za-z0-9_\-./?=&%+]*$/;

const checkPath = (path) => {
  if (typeof path !== 'string' || !SAFE_PATH.test(path)) {
    throw new Error('Недопустимый путь запроса к API: ' + String(path));
  }
  return path;
};

const jsonData = async (res) => {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = (data && (data.error || data.reason)) || 'HTTP ' + res.status;
    throw Object.assign(new Error(message), { status: res.status, code: data?.code, data });
  }
  return data;
};

async function getJson(path) {
  return jsonData(await fetch(new URL(checkPath(path), API)));
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(new URL(checkPath(path), API), {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return jsonData(res);
}

// ---- каталог, поиск, клиенты ----

export const fetchCategories = () => getJson('/api/categories');
export const fetchCustomers = () => getJson('/api/customers');
export const searchProducts = (q) => getJson('/api/search?q=' + encodeURIComponent(q));
export const fetchAutocomplete = (q) => getJson('/api/autocomplete?q=' + encodeURIComponent(q));
export const fetchProductsByCategory = (category) =>
  getJson('/api/products?category=' + encodeURIComponent(category));
export const fetchProduct = (id) => getJson('/api/products/' + encodeURIComponent(String(id)));

// Расценка строк движком условий (бэкенд): и для корзины целиком, и для одной строки
// в карточке товара. Бросает Error с message из ответа.
export function priceLines(customerId, lines) {
  return api('/api/cart/price', { method: 'POST', body: { customerId, lines } });
}

// Список библиотеки кабинета — без разбора JSON (странице нужен массив или пусто).
export async function fetchLibrary(customerId) {
  const list = await api('/api/layout/library?customerId=' + encodeURIComponent(customerId));
  return Array.isArray(list) ? list : [];
}

// Цена нанесения — калькулятор (отдельная услуга). Если он недоступен (не запущен,
// не отвечает) — цена считается по его же правилам здесь: frontend/lib/imprint-rules.js
// (тест сверяет их с calculator/main.py), ответ той же формы.
export async function calculateImprint({ productId, method, quantity, colors }) {
  try {
    const res = await fetch(new URL('/api/calculate', CALC), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: productId, method, quantity, colors }),
    });
    if (res.ok) return await res.json();
  } catch {
    // калькулятор недоступен — ниже считаем по его правилам
  }
  return calculateImprintLocal({ productId, method, quantity, colors });
}

export function layoutFileUrl(layoutId) {
  return new URL('/api/layout/' + encodeURIComponent(layoutId) + '/file', API).href;
}
