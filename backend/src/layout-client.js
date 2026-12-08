// Клиент внешнего модуля проверки макетов (layout-service) — единственное место, где
// сайт говорит с модулем. Сайт не разбирает PDF и не знает техтребований: он передаёт
// модулю состав корзины (сценарий) и файлы, а получает отчёты, вердикт и разрешение
// на оформление заказа. Контракт — docs/layout-module.md.
//
// Настройка: LAYOUT_SERVICE_URL — адрес модуля; LAYOUT_SERVICE_KEY — ключ роли «сайт»
// (в локальном режиме модуля ключей нет). Ошибки модуля возвращаются с тем же статусом
// и кодом: роуты бэкенда показывают их клиенту как есть.

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);

const enc = encodeURIComponent;
const scenarioPath = (id, tail = '') => `/v1/scenarios/${enc(id)}${tail}`;
const linePath = (id, lineId, tail = '') => `${scenarioPath(id)}/lines/${enc(lineId)}${tail}`;

function makeLayoutClient({ baseUrl, key, timeoutMs = 60000, fetchImpl = globalThis.fetch }) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  // Адрес модуля задаётся окружением — проверяем его один раз, при создании клиента:
  // только http(s) и без учётных данных; что-то другое означает ошибку конфигурации.
  if (base) {
    let parsed;
    try {
      parsed = new URL(base);
    } catch {
      throw new Error('LAYOUT_SERVICE_URL: некорректный адрес — ' + base);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('LAYOUT_SERVICE_URL: только http(s), получилось — ' + parsed.protocol);
    }
  }
  const configured = Boolean(base);

  // JSON-запрос к модулю. Статус и код ошибки сохраняются в исключении: роуты бэкенда
  // отдают их фронту как есть, а фронт действует по коду (например, terms-mismatch).
  async function call(method, path, body) {
    if (!configured) {
      throw httpError(503, 'Модуль проверки макетов не подключён: задайте LAYOUT_SERVICE_URL на бэкенде', {
        code: 'module-not-configured',
      });
    }
    let res;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(key ? { Authorization: 'Bearer ' + key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw httpError(502, 'Модуль проверки макетов не отвечает', { code: 'module-unreachable', cause: e });
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = (data && data.error) || {};
      throw httpError(res.status, err.message || `Модуль проверки макетов: HTTP ${res.status}`, {
        code: err.code || 'module-error',
        details: err.details,
      });
    }
    return data;
  }

  return {
    configured,
    call, // тесты и новые маршруты модуля — без правки клиента
    health: () => call('GET', '/v1/health'),
    parameters: () => call('GET', '/v1/parameters'),
    catalog: () => call('GET', '/v1/presets'),
    revisionTerms: () => call('GET', '/v1/revision-terms'),

    // ---- макеты ----
    uploadAndCheck: (body) => call('POST', '/v1/checks', body),
    checkLayout: (layoutId, presetId) => call('POST', `/v1/layouts/${enc(layoutId)}/check`, { presetId }),

    // Файл макета — бинарный ответ модуля (проксируется в ответ сайта как есть).
    async download(layoutId) {
      if (!configured) {
        throw httpError(503, 'Модуль проверки макетов не подключён: задайте LAYOUT_SERVICE_URL на бэкенде', {
          code: 'module-not-configured',
        });
      }
      let res;
      try {
        res = await fetchImpl(`${base}/v1/layouts/${enc(layoutId)}/file`, {
          headers: key ? { Authorization: 'Bearer ' + key } : {},
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw httpError(502, 'Модуль проверки макетов не отвечает', { code: 'module-unreachable', cause: e });
      }
      if (!res.ok) {
        let err = {};
        try {
          err = (await res.json()).error || {};
        } catch {
          err = {};
        }
        throw httpError(res.status, err.message || `Модуль проверки макетов: HTTP ${res.status}`, { code: err.code || 'module-error' });
      }
      return res;
    },

    // ---- сценарий корзины ----
    openScenario: (body) => call('POST', '/v1/scenarios', body),
    getScenario: (id) => call('GET', scenarioPath(id)),
    syncScenario: (id, lines) => call('PUT', scenarioPath(id, '/lines'), { lines }),
    attachLayout: (id, lineId, body) => call('PUT', linePath(id, lineId, '/layout'), body),
    removeLayout: (id, lineId) => call('DELETE', linePath(id, lineId, '/layout')),
    recheckLine: (id, lineId) => call('POST', linePath(id, lineId, '/recheck')),
    resolve: (id) => call('POST', scenarioPath(id, '/resolve')),
    decide: (id, body) => call('POST', scenarioPath(id, '/decisions'), body),
    complete: (id, body) => call('POST', scenarioPath(id, '/complete'), body),
  };
}

module.exports = { makeLayoutClient };
