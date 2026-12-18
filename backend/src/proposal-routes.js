// Роуты конструктора КП: кабинет покупателя и публичная страница. Логики здесь нет —
// всё делает ядро (proposal/src через proposal-core.js): роут разбирает запрос, зовёт
// функцию кабинета и складывает ответ; отказ ядра (CabinetError) становится статусом HTTP.
//
// Доступ: кабинет — по customerId в запросе (входа в прототипе нет, как у корзины);
// публичная страница — по ссылке-токену и открытому доступу после гейта. Открытый доступ
// живёт в HttpOnly cookie с путём только под эту ссылку, 12 часов; идентификатор сессии
// наружу не отдаётся. Клиент шлёт события пачками — время смотрения считает ядро, не клиент.

const express = require('express');
const crypto = require('crypto');

const httpError = (status, message) => Object.assign(new Error(message), { status });
const STATUS_OF = { invalid: 400, forbidden: 403, not_found: 404, conflict: 409 };
const MAX_LINES = 200;
const FORMATS = ['pdf', 'xlsx', 'docx'];
const ACCESS_COOKIE = 'gifts_kp';
const ACCESS_ID = /^[0-9a-f-]{36}$/;
const ACCESS_TTL_MS = 12 * 3600 * 1000;

// Пароль ссылки: scrypt с солью, сверка за постоянное время. Формат хранения — scrypt$соль$хеш.
const hashPassword = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
};
const verifyPassword = (stored, password) => {
  const m = typeof stored === 'string' ? stored.match(/^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/) : null;
  if (!m) return false;
  const hash = crypto.scryptSync(String(password), m[1], 64);
  const expected = Buffer.from(m[2], 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
};

const parseCookies = (req) =>
  Object.fromEntries(
    String(req.headers.cookie ?? '')
      .split(/;\s*/)
      .filter(Boolean)
      .map((pair) => {
        const i = pair.indexOf('=');
        return i < 0 ? [pair, ''] : [pair.slice(0, i), decodeURIComponent(pair.slice(i + 1))];
      }),
  );
// Cookie отдельная для каждой ссылки: две ссылки в одном браузере не мешают друг другу.
const cookieName = (token) => `${ACCESS_COOKIE}_${String(token).replace(/[^0-9a-f]/g, '').slice(0, 16)}`;
const accessIdOf = (req, token) => {
  const value = parseCookies(req)[cookieName(token)];
  return typeof value === 'string' && ACCESS_ID.test(value) ? value : null;
};

function makeProposalRoutes({ proposal, engine, store, pdf }) {
  const router = express.Router();
  const { core, rules } = proposal;
  const now = () => new Date().toISOString();
  const pubDeps = () => ({ hash: hashPassword, verify: verifyPassword, token: core.randomToken, accessId: () => crypto.randomUUID(), now: now() });

  // Ошибка с HTTP-статусом уходит клиенту с её кодом; отказ ядра — статусом по его коду; прочее — 500.
  const fail = (res, err, log) => {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err && STATUS_OF[err.code]) return res.status(STATUS_OF[err.code]).json({ error: err.message, code: err.code });
    console.error(log, err);
    return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  };
  const wrap = (log, handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      fail(res, err, log);
    }
  };
  const customerIdOf = (req) => {
    const id = req.body?.customerId ?? req.query.customerId;
    return typeof id === 'string' ? id : '';
  };
  const formatOf = (value) => {
    if (!FORMATS.includes(value)) throw httpError(400, 'Формат файла — pdf, xlsx или docx');
    return value;
  };

  // ---- снимок из корзины: цены — движок, нанесение — правила калькулятора, картинки — иллюстрации ----
  // «(вымышл.)» — пометка демо-данных каталога; в документе, который уходит клиенту, её нет.
  const demoName = (name) => String(name ?? '').replace(/\s*\(вымышл\.\)/, '');
  const linesOf = (input) => {
    if (!Array.isArray(input) || !input.length || input.length > MAX_LINES) throw httpError(400, `lines — от 1 до ${MAX_LINES} строк корзины`);
    return input.map((l, i) => {
      const sku = engine.skuById.get(String(l?.sku ?? l?.product_id ?? '')) ?? String(l?.sku ?? '');
      const method = typeof l?.imprint?.method === 'string' ? l.imprint.method : typeof l?.method === 'string' ? l.method : typeof l?.print_method_code === 'string' ? l.print_method_code : null;
      const lineId = typeof l?.lineId === 'string' && l.lineId ? l.lineId : typeof l?.cartItemId === 'string' && l.cartItemId ? l.cartItemId : `l${i + 1}`;
      return {
        lineId,
        sku,
        qty: Math.max(1, Math.round(Number(l?.qty ?? l?.quantity) || 0)),
        imprint: method && method !== 'none' ? { method, colors: Math.max(1, Math.round(Number(l?.imprint?.colors ?? l?.colors) || 1)) } : null,
      };
    });
  };
  async function snapshotInput(customerId, lines) {
    const customer = engine.catalog.customers.get(customerId);
    if (!customer) throw httpError(400, 'Клиент ' + customerId + ' не найден');
    const date = now().slice(0, 10);
    const priced = await engine.priceCart(customerId, lines.map((l) => ({ sku: l.sku, qty: l.qty })), date);
    const { calculateImprintLocal } = await rules;
    return {
      customer: { ...customer, name: demoName(customer.name) },
      date,
      priced,
      lines,
      products: [...engine.catalog.products.values()].map((p) => ({ ...p, productId: p.productId ?? engine.idBySku.get(p.sku) ?? null })),
      imagesBySku: (sku) => proposal.imagesBySku(engine.catalog.products, sku),
      imprintQuote: (line) =>
        line.imprint
          ? core.imprintQuoteFromCalc(calculateImprintLocal({ productId: engine.idBySku.get(line.sku), method: line.imprint.method, quantity: line.qty, colors: line.imprint.colors }))
          : null,
      terms: engine.catalog.terms,
      validityDays: 30,
      markupPct: null,
    };
  }

  // Имя файла браузер читает из Content-Disposition — для ответа с другого origin заголовок
  // нужно раскрыть явно, иначе сохранение получит имя «file» без расширения.
  const sendFile = (res, file) => {
    const ascii = file.filename.replace(/[^\x20-\x7e]/g, '_');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
    res.send(Buffer.from(file.bytes));
  };
  // Страница печати — тот же HTML, что уходит в PDF: браузер открывает её, когда PDF на сервере
  // не настроен, и сохраняет как PDF через диалог печати
  const printPage = (version) => core.printHtml(core.resolveDocument(version.snapshot, version.overrides, version.settings.templateId, version.settings));
  // Excel и Word собирает ядро; PDF — печать того же HTML (без Chromium — честный 503, страница предложит печать браузером)
  const build = async (version, format) => {
    if (format === 'pdf') {
      if (!pdf?.available) throw httpError(503, 'PDF-рендер не настроен: сохраните страницу печатью браузера');
      return { bytes: await pdf.render(printPage(version)), mime: core.fileMime('pdf'), filename: core.fileName(version, 'pdf') };
    }
    return core.buildFile(version, format, proposal.rasterize);
  };

  // ===== кабинет покупателя =====

  // Справочники для экранов: шаблоны, лимиты, доступность PDF
  router.get('/proposals/meta', (req, res) => {
    res.json({ templates: core.TEMPLATES.map(({ id, name, description, layout, withImages }) => ({ id, name, description, layout, withImages })), pdf: Boolean(pdf?.available) });
  });

  router.get('/proposals/notices', wrap('Уведомления КП:', (req, res) => {
    res.json({ notices: core.noticeViews(store.get(), customerIdOf(req)) });
  }));

  router.post('/proposals/notices/read', wrap('Уведомления КП прочитаны:', (req, res) => {
    const customerId = customerIdOf(req);
    store.update((s) => core.markNoticesRead(s, customerId, req.body?.ids ?? 'all'));
    res.json({ notices: core.noticeViews(store.get(), customerId) });
  }));

  // «Мои КП»: черновики и итоги со статусами, ссылками и счётчиками просмотров
  router.get('/proposals', wrap('Список КП:', (req, res) => {
    const customerId = customerIdOf(req);
    const items = core.listFor(store.get(), customerId, now());
    res.json({ items, countLabel: core.proposalsCountLabel(items.length), notices: core.noticeViews(store.get(), customerId) });
  }));

  // Расчёт корзины до создания черновика — экран «Корзина → КП»: те же снимок и наценка
  // профиля, что пойдут в предложение. Вход тот же, что у создания.
  router.post('/proposals/preview', wrap('Расчёт корзины для КП:', async (req, res) => {
    const input = await snapshotInput(customerIdOf(req), linesOf(req.body?.lines));
    res.json(core.previewOf(core.makeSnapshot(input)));
  }));

  // Черновик из строк корзины. Вход: { customerId, lines: [{ sku | product_id, qty, method | imprint: {method, colors} }] }
  router.post('/proposals', wrap('Создание КП:', async (req, res) => {
    const customerId = customerIdOf(req);
    const input = await snapshotInput(customerId, linesOf(req.body?.lines));
    let created;
    store.update((s) => {
      created = core.createDraft(s, input, now());
      return created.state;
    });
    res.status(201).json({ id: created.proposal.id, view: core.editorView(store.get(), customerId, created.proposal.id, now()) });
  }));

  // Конструктор: документ (HTML), поля для редактора, настройки, деньги, ссылка
  router.get('/proposals/:id', wrap('КП:', (req, res) => {
    const customerId = customerIdOf(req);
    res.json({ view: core.editorView(store.get(), customerId, req.params.id, now()) });
  }));

  // Автосохранение правок: { customerId, patch: { «ключ блока»: значение | null } }
  router.put('/proposals/:id/overrides', wrap('Правки КП:', (req, res) => {
    const customerId = customerIdOf(req);
    store.update((s) => core.saveOverrides(s, customerId, req.params.id, req.body?.patch, now()).state);
    res.json({ view: core.editorView(store.get(), customerId, req.params.id, now()) });
  }));

  // Настройки документа: { customerId, templateId?, title?, recipientCompany?, recipientPerson?, validityDays?, markupPct? }
  router.put('/proposals/:id/settings', wrap('Настройки КП:', (req, res) => {
    const customerId = customerIdOf(req);
    const { customerId: _omit, patch, ...rest } = req.body ?? {};
    store.update((s) => core.saveSettings(s, customerId, req.params.id, patch ?? rest, now()).state);
    res.json({ view: core.editorView(store.get(), customerId, req.params.id, now()) });
  }));

  // Загрузка картинки: { customerId, dataUrl, sku?, alt? } — формат проверяется по байтам в ядре
  router.post('/proposals/:id/assets', wrap('Картинка КП:', (req, res) => {
    const customerId = customerIdOf(req);
    const { dataUrl, sku, alt } = req.body ?? {};
    let image;
    store.update((s) => {
      const added = core.addAsset(s, customerId, req.params.id, { dataUrl, sku: sku ?? null, alt }, now());
      image = added.image;
      return added.state;
    });
    res.status(201).json({ image: { ref: image.ref, mime: image.mime, dataUrl: image.dataUrl }, view: core.editorView(store.get(), customerId, req.params.id, now()) });
  }));

  const act = (name, log, fn) =>
    router.post(`/proposals/:id/${name}`, wrap(log, (req, res) => {
      const customerId = customerIdOf(req);
      store.update((s) => fn(s, customerId, req));
      res.json({ view: core.editorView(store.get(), customerId, req.params.id, now()) });
    }));

  act('finalize', 'Фиксация КП:', (s, customerId, req) => core.finalize(s, customerId, req.params.id, now()).state);
  act('copy', 'Копия КП в черновик:', (s, customerId, req) => core.copyToDraft(s, customerId, req.params.id, req.body?.versionId ?? null, now()).state);
  act('publish', 'Публикация КП:', (s, customerId, req) => {
    const { mode, password, emails, expiresDays } = req.body ?? {};
    return core.publish(s, customerId, req.params.id, { mode, password, emails, expiresDays }, pubDeps()).state;
  });
  act('revoke', 'Отзыв ссылки:', (s, customerId, req) => core.revoke(s, customerId, req.body?.publicationId, now()));

  router.get('/proposals/:id/analytics', wrap('Аналитика КП:', (req, res) => {
    res.json(core.analyticsOf(store.get(), customerIdOf(req), req.params.id, now()));
  }));

  router.get('/proposals/:id/history', wrap('История КП:', (req, res) => {
    res.json(core.historyOf(store.get(), customerIdOf(req), req.params.id));
  }));

  router.get('/proposals/:id/download/:format', wrap('Файл КП:', async (req, res) => {
    const customerId = customerIdOf(req);
    const view = core.editorView(store.get(), customerId, req.params.id, now());
    sendFile(res, await build(store.get().versions[view.versionId], formatOf(req.params.format)));
  }));

  router.get('/proposals/:id/print', wrap('Страница печати КП:', (req, res) => {
    const customerId = customerIdOf(req);
    const view = core.editorView(store.get(), customerId, req.params.id, now());
    res.type('html').send(printPage(store.get().versions[view.versionId]));
  }));

  // ===== публичная страница (без customerId): обложка → гейт → документ, события, файлы =====

  router.get('/public/:token', wrap('Обложка КП:', (req, res) => {
    res.json(core.cover(store.get(), req.params.token, now()));
  }));

  // Гейт: { password } или { email, consent: true }. Открытый доступ — только в cookie.
  // Статусы как у входа в кабинет: 401 — не угадал (с остатком попыток), 429 — лимит попыток,
  // 410 — ссылка закрыта, 404 — такой ссылки нет.
  router.post('/public/:token/unlock', wrap('Вход по ссылке КП:', (req, res) => {
    const { password, email, consent } = req.body ?? {};
    let result;
    store.update((s) => {
      const r = core.unlock(s, { token: req.params.token, password, email, consent }, pubDeps());
      result = r.result;
      return r.state;
    });
    const status = { ok: 200, wrong: 401, locked: 429, revoked: 410, expired: 410, missing: 404 }[result.status];
    if (result.status === 'ok') res.cookie(cookieName(req.params.token), result.accessId, { httpOnly: true, sameSite: 'lax', path: `/api/public/${req.params.token}`, maxAge: ACCESS_TTL_MS });
    res.status(status).json(result.status === 'ok' ? { status: 'ok', viewer: result.viewer } : result);
  }));

  router.get('/public/:token/view', wrap('Документ КП:', (req, res) => {
    res.json({ ...core.publicDocument(store.get(), req.params.token, accessIdOf(req, req.params.token), now()), css: core.KP_CSS });
  }));

  // События просмотров пачкой: { sessionId, events: [{ t: 'start'|'hb'|'item'|'download'|'cta', … }] }
  router.post('/public/:token/events', wrap('События КП:', (req, res) => {
    store.update((s) => core.recordEvents(s, { token: req.params.token, accessId: accessIdOf(req, req.params.token), sessionId: req.body?.sessionId, events: req.body?.events }, now()));
    res.status(204).end();
  }));

  router.get('/public/:token/download/:format', wrap('Файл КП по ссылке:', async (req, res) => {
    const token = req.params.token;
    const version = core.publicVersion(store.get(), token, accessIdOf(req, token), now());
    sendFile(res, await build(version, formatOf(req.params.format)));
  }));

  router.get('/public/:token/print', wrap('Страница печати КП по ссылке:', (req, res) => {
    const token = req.params.token;
    res.type('html').send(printPage(core.publicVersion(store.get(), token, accessIdOf(req, token), now())));
  }));

  return router;
}

module.exports = { makeProposalRoutes };
