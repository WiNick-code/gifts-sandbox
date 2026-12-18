// Клиент API сайта для страниц фронтенда: единственный модуль, откуда браузер ходит
// на бэкенд (API) и калькулятор нанесения (CALC). Адреса задаются окружением сборки
// (NEXT_PUBLIC_API_URL, NEXT_PUBLIC_CALCULATOR_URL) и при загрузке модуля разбираются
// и проверяются: протокол http(s), без учётных данных в URL — что-то другое означает
// ошибку конфигурации, и запросы не уходят на непонятный адрес. Адрес бэкенда в прототипе
// по локальной сети может следовать за именем хоста страницы («follow-host», ниже).
// Запрос всегда строится как new URL(относительный путь, проверенный origin).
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

export const CALC = httpOrigin(process.env.NEXT_PUBLIC_CALCULATOR_URL, 'http://localhost:8000', 'адрес калькулятора');

// Адрес бэкенда — явный (NEXT_PUBLIC_API_URL, по умолчанию localhost:3001) либо «follow-host»:
// прототип по локальной сети называет бэкенд именем хоста самой страницы (scripts/prototype.ts).
// Открытый доступ публичной страницы КП живёт в cookie, а cookie приходит только на тот же сайт:
// страница на localhost и бэкенд на адресе сети — разные сайты, и гейт открывался бы, а документ — нет.
// Имя хоста страницы — не «непонятный адрес»: запрос всё так же строится как проверенный путь
// на этом хосте и порту бэкенда. На сервере отрисовки имени нет — там запросы не делаются.
const API_CONFIGURED = process.env.NEXT_PUBLIC_API_URL === 'follow-host' ? '' : process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const API_ORIGIN = API_CONFIGURED ? httpOrigin(API_CONFIGURED, '', 'адрес бэкенда') : '';
const API_PORT = Number(process.env.NEXT_PUBLIC_API_PORT) || 3001;
const apiOrigin = () => API_ORIGIN || `http://${typeof window === 'undefined' ? 'localhost' : window.location.hostname}:${API_PORT}`;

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

// Параметры запроса: credentials — когда бэкенду нужны его cookie (публичная страница КП);
// keepalive — запрос переживёт закрытие страницы (последняя пачка событий просмотра).
const requestOptions = ({ credentials = 'same-origin', keepalive = false } = {}) => ({ credentials, keepalive });

async function getJson(path, options) {
  return jsonData(await fetch(new URL(checkPath(path), apiOrigin()), requestOptions(options)));
}

export async function api(path, { method = 'GET', body, credentials, keepalive } = {}) {
  const res = await fetch(new URL(checkPath(path), apiOrigin()), {
    ...requestOptions({ credentials, keepalive }),
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return jsonData(res);
}

// Файл с бэкенда (Excel, Word, PDF КП) — запросом, а не ссылкой: ошибка сервера (чужое КП,
// итог не меняется, PDF без Chromium) покажется сообщением, а не пустой вкладкой. Имя файла —
// из Content-Disposition, где оно продублировано в UTF-8.
async function fetchFile(path, options) {
  const res = await fetch(new URL(checkPath(path), apiOrigin()), requestOptions(options));
  if (!res.ok) return jsonData(res);
  const disposition = res.headers.get('content-disposition') ?? '';
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const ascii = disposition.match(/filename="([^"]*)"/);
  return { blob: await res.blob(), filename: utf8 ? decodeURIComponent(utf8[1]) : ascii ? ascii[1] : 'file' };
}

// Страница печати — HTML того же документа, что уходит в PDF: её открывает браузер,
// когда PDF на сервере не настроен (в диалоге печати — «Сохранить как PDF»).
async function fetchHtml(path, options) {
  const res = await fetch(new URL(checkPath(path), apiOrigin()), requestOptions(options));
  if (!res.ok) return jsonData(res);
  return res.text();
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
  return new URL('/api/layout/' + encodeURIComponent(layoutId) + '/file', apiOrigin()).href;
}

// ---- коммерческие предложения: кабинет покупателя ----
// Кабинет — по customerId из шапки (входа в прототипе нет, как у корзины). Сервер делает всю
// работу: считает цены, собирает документ и файлы, печатает подписи (суммы, даты, статусы);
// страницы только показывают ответы и шлют правки.

const kpId = encodeURIComponent;
const forCustomer = (path, customerId) => path + (path.includes('?') ? '&' : '?') + 'customerId=' + encodeURIComponent(customerId);
const kpBase = (id) => '/api/proposals/' + kpId(String(id));

export const fetchProposalMeta = () => getJson('/api/proposals/meta');
export const fetchProposals = (customerId) => getJson(forCustomer('/api/proposals', customerId));
export const fetchProposalNotices = (customerId) => getJson(forCustomer('/api/proposals/notices', customerId));
export const readProposalNotices = (customerId, ids = 'all') =>
  api('/api/proposals/notices/read', { method: 'POST', body: { customerId, ids } });

// lines — строки корзины: { lineId | cartItemId, sku | product_id, qty | quantity, method | imprint: {method, colors} }.
// Расчёт показывает экран «Корзина → КП» до создания; create создаёт черновик того же состава.
export const previewProposalCart = (customerId, lines) =>
  api('/api/proposals/preview', { method: 'POST', body: { customerId, lines } });
export const createProposal = (customerId, lines) =>
  api('/api/proposals', { method: 'POST', body: { customerId, lines } }); // → { id, view }
// Роуты конструктора отвечают { view } — свежим видом документа после правки; страницам нужен сам вид.
const viewOf = (request) => request.then((r) => r.view);
export const fetchProposal = (customerId, id) => viewOf(getJson(forCustomer(kpBase(id), customerId)));
export const saveProposalOverrides = (customerId, id, patch) =>
  viewOf(api(kpBase(id) + '/overrides', { method: 'PUT', body: { customerId, patch } }));
export const saveProposalSettings = (customerId, id, patch) =>
  viewOf(api(kpBase(id) + '/settings', { method: 'PUT', body: { customerId, patch } }));
// upload: { dataUrl, sku?, alt? } — формат и размер сервер проверяет по байтам. Ответ: { image, view }
export const uploadProposalImage = (customerId, id, upload) =>
  api(kpBase(id) + '/assets', { method: 'POST', body: { customerId, ...upload } });

// Действия над предложением: finalize (зафиксировать), copy (итог → черновик), publish
// ({ mode, password | emails, expiresDays }), revoke ({ publicationId }). Ответ — свежий вид конструктора.
export const proposalAction = (customerId, id, action, extra = {}) =>
  viewOf(api(kpBase(id) + '/' + action, { method: 'POST', body: { customerId, ...extra } }));

export const fetchProposalAnalytics = (customerId, id) => getJson(forCustomer(kpBase(id) + '/analytics', customerId));
export const fetchProposalHistory = (customerId, id) => getJson(forCustomer(kpBase(id) + '/history', customerId));
export const fetchProposalFile = (customerId, id, format) =>
  fetchFile(forCustomer(kpBase(id) + '/download/' + format, customerId));
export const fetchProposalPrint = (customerId, id) => fetchHtml(forCustomer(kpBase(id) + '/print', customerId));

// ---- публичная страница КП (без входа в кабинет) ----
// Доступ по ссылке-токену; открытый доступ — в HttpOnly cookie бэкенда, отдельной для каждой
// ссылки, поэтому каждый запрос уходит с cookies. unlock: { password } или { email, consent: true };
// отказ — Error с status (401 — не угадал, 429 — лимит попыток, 410 — ссылка закрыта) и data — телом ответа.
export const fetchProposalCover = (token) => getJson('/api/public/' + kpId(String(token)));
export const unlockProposal = (token, body) =>
  api('/api/public/' + kpId(String(token)) + '/unlock', { method: 'POST', body, credentials: 'include' });
export const fetchPublicProposal = (token) =>
  api('/api/public/' + kpId(String(token)) + '/view', { credentials: 'include' });
export const sendProposalEvents = (token, sessionId, events, { keepalive = false } = {}) =>
  api('/api/public/' + kpId(String(token)) + '/events', {
    method: 'POST',
    body: { sessionId, events },
    credentials: 'include',
    keepalive,
  });
export const fetchPublicProposalFile = (token, format) =>
  fetchFile('/api/public/' + kpId(String(token)) + '/download/' + format, { credentials: 'include' });
export const fetchPublicProposalPrint = (token) =>
  fetchHtml('/api/public/' + kpId(String(token)) + '/print', { credentials: 'include' });
