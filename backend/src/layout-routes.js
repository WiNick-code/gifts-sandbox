// Роуты сайта вокруг внешнего модуля проверки макетов (layout-service): каталог пресетов,
// сценарий корзины, оформление заказа с макетами, «Мои макеты» и корзины без макета.
//
// Разделение ответственности: модуль проверяет PDF, хранит макеты и решает, можно ли
// оформлять заказ (сценарий: всё хорошо → макеты присоединяются; ошибки → «сохранить
// корзину без макета» или «оформить с доработкой» по согласию). Сайт хранит только своё:
// заказ (с отчётами макетов на момент оформления), ссылки кабинета и сохранённые
// корзины. Бэкенд не доверяет фронту в вопросах макетов: перед оформлением он сам
// спрашивает разрешение у модуля (resolve), а завершает сценарий только своим номером заказа.

const express = require('express');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status }, extra);

const HEX64 = /^[0-9a-f]{64}$/;
const DECISIONS = ['save-without-layout', 'order-with-revision'];
const MAX_CART_LINES = 200;

// Строки сценария: каждой нужны идентификатор строки корзины сайта и пресет техтребований.
const linesOf = (input) => {
  if (!Array.isArray(input)) throw httpError(400, 'lines должен быть массивом строк корзины');
  return input.map((l) => {
    if (!l || typeof l.lineId !== 'string' || !l.lineId || typeof l.presetId !== 'string' || !l.presetId) {
      throw httpError(400, 'Каждой строке корзины нужны lineId и presetId');
    }
    return { lineId: l.lineId, presetId: l.presetId };
  });
};

const scenarioBody = (body) => {
  const { cartId, customerId } = body || {};
  if (typeof cartId !== 'string' || !cartId) throw httpError(400, 'Не задан cartId — идентификатор корзины');
  return {
    cartId,
    customerId: typeof customerId === 'string' && customerId ? customerId : null,
    lines: linesOf(body.lines),
  };
};

const idOf = (value, name) => {
  if (typeof value !== 'string' || !value) throw httpError(400, `Не задан ${name}`);
  return value;
};

// Слой нанесения строки заказа: макет и отчёт на момент оформления (вид модуля → запись заказа).
const imprintForOrder = (im) => ({
  presetId: im.presetId,
  presetName: im.presetName,
  layoutId: im.layoutId,
  fileName: im.fileName,
  source: im.source,
  needsRevision: im.needsRevision,
  report: im.report,
});

function makeLayoutRoutes({ layout, library, orderStore, engine }) {
  const router = express.Router();

  // Ошибка с HTTP-статусом (валидация, ответ модуля) уходит клиенту с её кодом; прочее — 500.
  const fail = (res, err, log) => {
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details ? { details: err.details } : {}),
      });
    }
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

  // ---- состояние модуля и каталог ----

  // Подключён ли модуль: корзина по этому ответу решает, доступны ли макеты.
  router.get('/layout/health', async (req, res) => {
    if (!layout.configured) return res.json({ configured: false, ok: false, source: null });
    try {
      const health = await layout.health();
      res.json({ configured: true, ok: true, source: health.store });
    } catch {
      res.json({ configured: true, ok: false, source: null });
    }
  });

  router.get('/layout/presets', wrap('Каталог пресетов:', async (req, res) => {
    const catalog = await layout.catalog();
    res.json({ presets: catalog.presets, source: catalog.source });
  }));

  router.get('/layout/parameters', wrap('Реестр параметров:', async (req, res) => {
    res.json(await layout.parameters());
  }));

  router.get('/layout/terms', wrap('Условия доработки:', async (req, res) => {
    res.json(await layout.revisionTerms());
  }));

  // ---- макеты (кабинет) ----

  // Загрузка с проверкой: личный кабинет проверяет макет по любому пресету каталога.
  router.post('/layout/check', wrap('Проверка макета:', async (req, res) => {
    const { pdfBase64, fileName, presetId, customerId } = req.body || {};
    res.json(await layout.uploadAndCheck({
      pdfBase64,
      fileName,
      presetId: idOf(presetId, 'presetId — пресет техтребований'),
      customerId: typeof customerId === 'string' ? customerId : null,
    }));
  }));

  // Файл макета — из хранилища модуля (карточка заказа: «Открыть макет»).
  router.get('/layout/:layoutId/file', wrap('Файл макета:', async (req, res) => {
    if (!HEX64.test(req.params.layoutId)) throw httpError(400, 'Некорректный идентификатор макета');
    const upstream = await layout.download(req.params.layoutId);
    if (!upstream.ok || !upstream.body) throw httpError(502, 'Модуль не отдал файл макета');
    // Байты не проходят через код сайта: поток модуля переводится в ответ клиента как есть.
    res.status(upstream.status);
    res.setHeader('Content-Type', 'application/pdf');
    // Имя скачивания — константа: заголовки из ответа модуля и данные запроса в ответ
    // клиента не переадресуем.
    res.setHeader('Content-Disposition', 'attachment; filename="maket.pdf"');
    await pipeline(Readable.fromWeb(upstream.body), res);
  }));

  router.get('/layout/library', (req, res) => {
    const { customerId } = req.query;
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    res.json(library.list(String(customerId)));
  });

  // Сохранение в кабинет — только прошедший проверку макет: спросим модуль по этому пресету.
  // Имя файла — каким его загрузил клиент: объект в модуле адресуется содержимым, и у того же
  // файла, загруженного раньше под другим именем, модуль вернёт первое имя.
  router.post('/layout/library', wrap('Сохранение в кабинет:', async (req, res) => {
    const body = req.body || {};
    const { customerId, layoutId, presetId } = body;
    if (!customerId || !layoutId || !presetId) throw httpError(400, 'Нужны customerId, layoutId и presetId');
    const checked = await layout.checkLayout(String(layoutId), String(presetId));
    if (!checked.report.ok) {
      throw httpError(409, 'Макет не прошёл проверку по этой технологии — сохранить в кабинет нельзя', {
        code: 'layout-not-passed',
      });
    }
    const ownName = path.basename(String(body.fileName || '')).slice(0, 255);
    const saved = library.add(String(customerId), {
      layoutId: String(layoutId),
      presetId: String(presetId),
      presetName: checked.report.presetName,
      fileName: ownName && ownName !== '.' ? ownName : checked.fileName ?? 'макет.pdf',
    });
    res.status(201).json(saved);
  }));

  // Удаление — единственная операция над сохранённым макетом: он неизменяем.
  router.delete('/layout/library', wrap('Удаление из кабинета:', async (req, res) => {
    const { customerId, layoutId, presetId } = req.query;
    if (!customerId || !layoutId || !presetId) throw httpError(400, 'Нужны customerId, layoutId и presetId');
    library.remove(String(customerId), String(layoutId), String(presetId));
    res.json({ deleted: true });
  }));

  // ---- сценарий корзины ----

  const scenario = (log, handler) => wrap(log, async (req, res) => {
    res.json(await handler(req));
  });

  // Открыть (или взять открытым) сценарий корзины: состав строк — с сайта.
  router.post('/layout/scenarios', scenario('Сценарий макетов:', async (req) => layout.openScenario(scenarioBody(req.body))));
  router.get('/layout/scenarios/:id', scenario('Сценарий макетов:', async (req) => layout.getScenario(req.params.id)));
  router.put('/layout/scenarios/:id/lines', scenario('Строки сценария:', async (req) => (
    layout.syncScenario(req.params.id, linesOf(req.body?.lines))
  )));
  router.put('/layout/scenarios/:id/lines/:lineId/layout', scenario('Макет строки:', async (req) => {
    const { pdfBase64, fileName, layoutId } = req.body || {};
    // либо новый файл, либо сохранённый объект (макет из кабинета)
    return layoutId
      ? layout.attachLayout(req.params.id, req.params.lineId, { layoutId: String(layoutId) })
      : layout.attachLayout(req.params.id, req.params.lineId, { pdfBase64, fileName });
  }));
  router.delete('/layout/scenarios/:id/lines/:lineId/layout', scenario('Снятие макета:', async (req) => (
    layout.removeLayout(req.params.id, req.params.lineId)
  )));
  router.post('/layout/scenarios/:id/lines/:lineId/recheck', scenario('Повторная проверка:', async (req) => (
    layout.recheckLine(req.params.id, req.params.lineId)
  )));
  router.post('/layout/scenarios/:id/resolve', scenario('Решение сценария:', async (req) => layout.resolve(req.params.id)));

  // Решение клиента по макетам с несоответствиями. «Сохранить без макета» — корзина
  // остаётся (сайт запоминает её состав, чтобы вернуться к ней из кабинета), макеты
  // снимаются, проверку можно запустить снова. «Оформить с доработкой» через этот маршрут
  // только фиксирует согласие; сам заказ оформляется /order/launch.
  router.post('/layout/scenarios/:id/decisions', scenario('Решение по макетам:', async (req) => {
    const { decision, termsVersion, customerId, cart } = req.body || {};
    if (!DECISIONS.includes(decision)) {
      throw httpError(400, 'decision: save-without-layout (сохранить корзину без макета) или order-with-revision');
    }
    const current = await layout.getScenario(req.params.id);
    if (current.scenario.customerId && customerId && current.scenario.customerId !== customerId) {
      throw httpError(403, 'Сценарий макетов принадлежит другому клиенту');
    }
    const data = decision === 'order-with-revision'
      ? await layout.decide(req.params.id, { decision, termsVersion })
      : await layout.decide(req.params.id, { decision });
    let savedCart = null;
    if (decision === 'save-without-layout') {
      const lines = Array.isArray(cart?.lines) ? cart.lines.slice(0, MAX_CART_LINES) : [];
      if (lines.length) {
        savedCart = orderStore.saveCart({
          scenarioId: current.scenario.id,
          cartId: current.scenario.cartId,
          customerId: customerId ?? current.scenario.customerId,
          iteration: data.scenario.iteration,
          lines,
        });
      }
    }
    return { ...data, savedCart };
  }));

  // ---- корзины без макета (личный кабинет → вернуться в корзину) ----

  router.get('/carts/saved', (req, res) => {
    const { customerId } = req.query;
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    res.json(orderStore.listSavedCarts(String(customerId)));
  });
  // Сохранённая корзина — только её владельцу: запись адресуется по id из запроса,
  // поэтому доступ сверяется с customerId владельца.
  router.get('/carts/saved/:id', (req, res) => {
    const record = orderStore.getSavedCart(req.params.id);
    if (!record) return res.status(404).json({ error: 'Сохранённая корзина не найдена' });
    const { customerId } = req.query;
    if (!customerId || String(record.customerId) !== String(customerId)) {
      return res.status(403).json({ error: 'Корзина другого клиента' });
    }
    res.json(record);
  });
  router.delete('/carts/saved/:id', (req, res) => {
    const record = orderStore.getSavedCart(req.params.id);
    if (!record) return res.status(404).json({ error: 'Сохранённая корзина не найдена' });
    const { customerId } = req.query;
    if (!customerId || String(record.customerId) !== String(customerId)) {
      return res.status(403).json({ error: 'Корзина другого клиента' });
    }
    orderStore.discardSavedCart(req.params.id);
    res.json({ deleted: true });
  });

  // ---- заказы ----

  router.get('/orders', (req, res) => {
    const { customerId } = req.query;
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    res.json(orderStore.listByCustomer(String(customerId)));
  });

  // Разрешение модуля на оформление: сайт сверяет состав корзины со сценарием, просит
  // resolve и — если клиент выбрал доработку — записывает его решение с согласием.
  async function permitFor({ scenarioId, cartId, customerId, siteLines, layoutDecision, termsVersion }) {
    if (layoutDecision !== undefined && layoutDecision !== 'order-with-revision') {
      throw httpError(400, 'layoutDecision: order-with-revision или не задан');
    }
    if (!siteLines.some((l) => l.lineId && l.presetId)) {
      throw httpError(400, 'Для оформления с макетами каждой строке корзины нужны lineId и presetId');
    }
    const lines = siteLines
      .filter((l) => l.lineId && l.presetId)
      .map((l) => ({ lineId: l.lineId, presetId: l.presetId }));
    const synced = await layout.syncScenario(scenarioId, lines);
    if (cartId && synced.scenario.cartId !== cartId) {
      throw httpError(409, 'Сценарий макетов относится к другой корзине — обновите страницу', { code: 'scenario-cart-mismatch' });
    }
    if (synced.scenario.customerId && synced.scenario.customerId !== customerId) {
      throw httpError(403, 'Сценарий макетов принадлежит другому клиенту');
    }
    const resolved = await layout.resolve(scenarioId);
    if (resolved.allowed || layoutDecision !== 'order-with-revision') return resolved;
    const decided = await layout.decide(scenarioId, { decision: 'order-with-revision', termsVersion });
    return { ...decided, allowed: Boolean(decided.permitToken) };
  }

  // Запуск заказа: условия оплаты проверяет движок, цены фиксируются в снимке.
  // Оформление с макетами разрешает только модуль: если у макетов есть несоответствия
  // и клиент ещё не решил, как поступить, заказ не оформляется (200 status:'layout_blocked'
  // с вердиктом и условиями доработки) — фронт показывает выбор из двух вариантов.
  router.post('/order/launch', wrap('Запуск заказа:', async (req, res) => {
    const { customerId, lines, date, outstandingDebt, cartId, scenarioId, layoutDecision, termsVersion } = req.body || {};
    if (!customerId) throw httpError(400, 'Не задан customerId');
    if (!Array.isArray(lines) || !lines.length) throw httpError(400, 'Корзина пуста: передайте lines: [{ sku, qty }]');
    const siteLines = lines.map((l) => ({
      sku: engine.skuById.get(String(l?.sku ?? l?.product_id)) ?? l?.sku,
      qty: Math.max(1, Math.round(Number(l?.qty) || 0)),
      lineId: typeof l?.lineId === 'string' && l.lineId ? l.lineId : null,
      presetId: typeof l?.presetId === 'string' && l.presetId ? l.presetId : null,
    }));

    let permit = null;
    if (scenarioId) {
      permit = await permitFor({
        scenarioId: String(scenarioId),
        cartId: typeof cartId === 'string' ? cartId : null,
        customerId,
        siteLines,
        layoutDecision,
        termsVersion,
      });
      if (!permit.allowed) {
        // оформление запрещено модулем: клиент выбирает «сохранить без макета» или «оформить с доработкой»
        return res.json({
          status: 'layout_blocked',
          allowed: false,
          verdict: permit.verdict,
          terms: permit.terms,
          scenario: permit.scenario,
        });
      }
    }

    const order = await engine.launchOrder(customerId, siteLines.map(({ sku, qty }) => ({ sku, qty })), date || new Date().toISOString().slice(0, 10), { outstandingDebt });
    if (order.status === 'blocked_credit_limit') {
      return res.status(409).json({ error: order.reason, status: order.status, code: 'credit-limit' });
    }

    // Сценарий закрывается номером заказа: макеты с отчётами уходят в заказ, разрешение гасится.
    const id = orderStore.nextId('ORD');
    const done = permit ? await layout.complete(scenarioId, { token: permit.permitToken, orderId: id }) : null;
    const imprints = new Map((done?.imprints ?? []).map((im) => [im.lineId, im]));
    const persisted = {
      ...order,
      id,
      cartId: typeof cartId === 'string' ? cartId : null,
      layoutScenarioId: done?.scenarioId ?? null,
      permitMode: done?.mode ?? null,
      layoutIteration: done?.iteration ?? null,
      needsLayoutRevision: done ? done.mode === 'revision' : false,
      revisionAgreement: done?.agreement ?? null,
      lines: order.lines.map((line, i) => {
        const im = siteLines[i].lineId ? imprints.get(siteLines[i].lineId) : null;
        return im ? { ...line, imprint: imprintForOrder(im) } : line;
      }),
    };
    orderStore.create(persisted);
    if (done) orderStore.discardSavedCarts(done.scenarioId);
    res.status(201).json(persisted);
  }));

  return router;
}

module.exports = { makeLayoutRoutes };
