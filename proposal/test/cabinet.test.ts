// Кабинет КП как чистые функции: тот же сценарий, что проходит интеграционный тест сервера
// (создать → правка → фиксация → публикация → гейт → события → кнопка → аналитика → копия),
// плюс границы доверия: чужой покупатель, правка итога, лимит попыток, просроченная ссылка.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  CABINET_KEY,
  CabinetError,
  MAX_ATTEMPTS,
  addAsset,
  analyticsOf,
  buildFile,
  bytesConcat,
  checkUpload,
  copyToDraft,
  cover,
  createDraft,
  crc32,
  editorView,
  emptyCabinet,
  fileName,
  finalize,
  formatDateRu,
  formatMoney,
  historyOf,
  listFor,
  loadCabinet,
  markNoticesRead,
  noticesFor,
  previewOf,
  proposalsCountLabel,
  publicDocument,
  publish,
  randomToken,
  recordEvents,
  resolveDocument,
  revoke,
  saveOverrides,
  saveSettings,
  unlock,
  validityHorizon,
  zipList,
} from '../src/index.ts';
import { INTERNAL_KEYS, allKeys, demoInput, demoSnapshot, DATE } from './helpers.ts';
import { fromKop } from '../../engine/src/money.ts';
import type { AnalyticsEvent } from '../src/types.ts';
import type { CabinetState } from '../src/index.ts';

const at = (min: number): string => new Date(Date.parse('2026-12-17T10:00:00Z') + min * 60000).toISOString();
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof CabinetError, `ожидался CabinetError, пришёл ${(e as Error).constructor.name}: ${(e as Error).message}`);
    return e.code;
  }
  throw new Error('ожидался отказ, а вызов прошёл');
};
const leaked = (value: unknown): string[] => [...allKeys(JSON.parse(JSON.stringify(value)))].filter((k) => INTERNAL_KEYS.includes(k));

// Хеш пароля и проверка — двойники серверных: в статике пароль хранится открыто, на сервере — scrypt.
function rig(): { token: () => string; accessId: () => string; hash: (pw: string) => string; verify: (stored: string, pw: string) => boolean } {
  let n = 100;
  return {
    token: () => `t${String(++n).padStart(31, '0')}`,
    accessId: () => `acc-${++n}`,
    hash: (pw) => `scrypt$demo$${pw}`,
    verify: (stored, pw) => stored === `scrypt$demo$${pw}`,
  };
}

async function drafted(customerId = 'C-102'): Promise<{ state: CabinetState; proposalId: string }> {
  const { state, proposal } = createDraft(emptyCabinet(), await demoInput(customerId), at(0));
  return { state, proposalId: proposal.id };
}

// Настоящий PNG, собранный вручную: формат проверяется по байтам, значит нужен корректный файл.
function pngBytes(w: number, h: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length);
    const body = bytesConcat([new TextEncoder().encode(type), data]);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(body));
    return bytesConcat([len, body, crc]);
  };
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, w);
  view.setUint32(4, h);
  ihdr[8] = 8; // глубина
  ihdr[9] = 6; // RGBA
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7) % 256;
  for (let y = 0; y < h; y += 1) raw[y * (1 + w * 4)] = 0; // фильтр «нет» в начале каждой строки
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytesConcat([signature, chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array(0))]);
}
const pngDataUrl = (w = 16, h = 16): string => `data:image/png;base64,${Buffer.from(pngBytes(w, h)).toString('base64')}`;
const svgDataUrl = (): string => 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"/>').toString('base64');
const NBSP = '\u00a0'; // ru-RU группирует разряды неразрывным пробелом
const firstViewer = (events: AnalyticsEvent[]): string | null => {
  const first = events[0];
  return first?.t === 'start' ? first.viewer : 'первое событие — не start';
};

test('сценарий целиком: черновик → правки → шаблон → итог → публикация → гейт → события → аналитика → копия', async () => {
  const r = rig();
  let state = emptyCabinet();
  const created = createDraft(state, await demoInput('C-102'), at(0));
  state = created.state;
  const id = created.proposal.id;
  assert.equal(id, 'p1');
  assert.equal(created.version.id, 'v2', 'идентификаторы — из одного счётчика');
  assert.equal(listFor(state, 'C-102', at(1))[0].status, 'draft');
  assert.equal(listFor(state, 'C-102', at(1))[0].total, 1886736, 'итог снимка — в рублях');
  assert.equal(code(() => publish(state, 'C-102', id, { mode: 'password', password: '1234' }, { hash: r.hash, token: r.token, now: at(1) })), 'conflict', 'публиковать можно только итог');

  // правки: вступительный текст и наименование позиции; всё переживает смену шаблона
  const intro = { type: 'doc' as const, content: [{ type: 'p' as const, content: [{ type: 'text' as const, text: 'Добрый день!' }] }] };
  let saved = saveOverrides(state, 'C-102', id, { 'doc.intro': intro, 'item.2_dtf_300_1.name': 'Термокружка с логотипом' }, at(2));
  state = saved.state;
  assert.equal(saved.version.updatedAt, at(2));
  state = saveSettings(state, 'C-102', id, { templateId: 'catalog', recipientCompany: 'ООО «Поляр»' }, at(3)).state;
  assert.equal(state.versions.v2.overrides['item.2_dtf_300_1.name'], 'Термокружка с логотипом', 'правка осталась при смене шаблона');
  let view = editorView(state, 'C-102', id, at(4));
  assert.equal(view.doc.layout, 'catalog');
  assert.equal(view.canEdit, true);
  assert.ok(view.doc.html.includes('data-kp-block="item.2_dtf_300_1.name"'), 'блоки помечены для редактора');
  const field = (key: string) => view.doc.fields.find((f) => f.key === key);
  assert.equal(field('item.2_dtf_300_1.name')?.overridden, true);
  assert.equal(field('item.2_dtf_300_1.name')?.value, 'Термокружка с логотипом');
  assert.equal(field('item.2_dtf_300_1.name')?.source, 'Термокружка 500мл');
  assert.equal(typeof field('item.2_dtf_300_1.description')?.source, 'object', 'исходное описание — документ, к нему вернёт «Сброс»');
  assert.equal(field('doc.intro')?.overridden, true);
  assert.equal(field('doc.title'), undefined, 'заголовок правится настройкой, а не как блок');

  // сброс = удалить ключ
  state = saveOverrides(state, 'C-102', id, { 'item.2_dtf_300_1.name': null }, at(5)).state;
  assert.equal('item.2_dtf_300_1.name' in state.versions.v2.overrides, false);

  // итог: новая замороженная версия с номером; текущая версия — итог
  state = saveSettings(state, 'C-102', id, { templateId: 'document' }, at(6)).state;
  const fin = finalize(state, 'C-102', id, at(10));
  state = fin.state;
  assert.equal(fin.version.id, 'v3');
  assert.equal(fin.version.number, 'КП-2026/1001');
  assert.equal(fin.version.parentId, 'v2');
  assert.equal(fin.version.frozen, true);
  assert.throws(() => { (fin.version.overrides as Record<string, unknown>).x = 1; }, TypeError, 'итог заморожен');
  assert.equal(listFor(state, 'C-102', at(11))[0].status, 'final');
  assert.equal(code(() => saveOverrides(state, 'C-102', id, { 'doc.intro': null }, at(11))), 'conflict', 'итог не редактируется');
  assert.equal(code(() => saveSettings(state, 'C-102', id, { title: 'x' }, at(11))), 'conflict');
  assert.equal(code(() => finalize(state, 'C-102', id, at(11))), 'conflict');
  view = editorView(state, 'C-102', id, at(11));
  assert.equal(view.canEdit, false);
  assert.ok(view.doc.html.includes('Добрый день!'));
  assert.equal(view.number, 'КП-2026/1001');

  // публикация за паролем; в обложке — ни цен, ни внутреннего
  const pub = publish(state, 'C-102', id, { mode: 'password', password: 'секрет', expiresDays: 7 }, { hash: r.hash, token: r.token, now: at(12) });
  state = pub.state;
  const token = pub.publication.token;
  assert.equal(pub.publication.access.passwordHash, 'scrypt$demo$секрет', 'пароль хранится хешем');
  const cv = cover(state, token, at(13));
  assert.equal(cv.status, 'active');
  assert.equal(cv.accessMode, 'password');
  assert.equal(cv.number, 'КП-2026/1001');
  assert.equal(cv.positions, 5);
  assert.deepEqual(leaked(cv), [], 'в обложке нет внутренних полей');
  assert.equal(JSON.stringify(cv).includes('1886736'), false, 'в обложке нет цен');
  assert.equal(listFor(state, 'C-102', at(13))[0].status, 'published');
  assert.equal(listFor(state, 'C-102', at(13))[0].link?.token, token);

  // гейт: неверный пароль считается, верный открывает доступ
  let res = unlock(state, { token, password: 'нет' }, { verify: r.verify, accessId: r.accessId, now: at(14) });
  assert.equal(res.result.status, 'wrong');
  assert.equal((res.result as { attemptsLeft: number }).attemptsLeft, MAX_ATTEMPTS - 1);
  state = res.state;
  res = unlock(state, { token, password: 'секрет' }, { verify: r.verify, accessId: r.accessId, now: at(14) });
  assert.equal(res.result.status, 'ok');
  state = res.state;
  const accessId = (res.result as { accessId: string }).accessId;
  const doc = publicDocument(state, token, accessId, at(15));
  assert.ok(doc.html.includes(`1${NBSP}886${NBSP}736`), 'клиент видит итог с наценкой');
  assert.deepEqual(leaked(doc), [], 'в публичном документе нет внутренних полей');
  assert.equal(doc.html.includes('data-kp-block'), false, 'публичный HTML без атрибутов редактора');
  assert.ok(doc.html.includes('data-kp-item="2"'), 'позиции помечены для аналитики');

  // события: кто смотрит — знает сессия доступа; кнопка — уведомление покупателю
  state = recordEvents(state, { token, accessId, sessionId: 'sess-0001', events: [{ t: 'start' }, { t: 'hb', item: 1 }, { t: 'item', item: 2 }, { t: 'download', format: 'pdf' }] }, at(16));
  assert.equal(firstViewer(state.events['sess-0001'].events), null, 'вход по паролю — зритель неизвестен');
  assert.equal(listFor(state, 'C-102', at(16))[0].status, 'viewed');
  state = recordEvents(state, { token, accessId, sessionId: 'sess-0001', events: [{ t: 'cta', action: 'approve', comment: 'Согласуем', name: 'Иван', email: 'Ivan@Polar.example', consent: true }] }, at(17));
  const notices = noticesFor(state, 'C-102');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].action, 'approve');
  assert.equal(notices[0].email, 'ivan@polar.example', 'email нормализован');
  assert.equal(listFor(state, 'C-102', at(18))[0].status, 'approved');
  assert.equal(listFor(state, 'C-102', at(18))[0].unread, 1);
  const an = analyticsOf(state, 'C-102', id, at(18));
  assert.equal(an.views, 1);
  assert.equal(an.sessions[0].downloads[0], 'pdf');
  assert.equal(an.sessions[0].cta[0], 'approve');
  assert.equal(an.cta[0].name, 'Иван');
  assert.equal(an.links[0].status, 'active');
  state = recordEvents(state, { token, accessId, sessionId: 'sess-0001', events: [{ t: 'cta', action: 'order', name: 'Иван', email: 'ivan@polar.example', consent: true }] }, at(19));
  assert.equal(noticesFor(state, 'C-102').length, 1, 'вторая кнопка за сеанс не считается');
  state = markNoticesRead(state, 'C-102', 'all');
  assert.equal(noticesFor(state, 'C-102')[0].read, true);

  // копия итога — черновик с родителем; новый итог получает следующий номер, старая ссылка закрывается
  const copy = copyToDraft(state, 'C-102', id, null, at(20));
  state = copy.state;
  assert.equal(copy.version.kind, 'draft');
  assert.equal(copy.version.parentId, 'v3');
  assert.equal(listFor(state, 'C-102', at(20))[0].status, 'draft');
  assert.equal(listFor(state, 'C-102', at(20))[0].link?.token, token, 'ссылка на прежний итог продолжает работать');
  assert.equal(code(() => copyToDraft(state, 'C-102', id, null, at(20))), 'conflict', 'текущая версия уже черновик');
  state = finalize(state, 'C-102', id, at(21)).state;
  assert.equal(state.versions[state.proposals[0].currentVersionId].number, 'КП-2026/1002');
  const pub2 = publish(state, 'C-102', id, { mode: 'password', password: 'секрет' }, { hash: r.hash, token: r.token, now: at(22) });
  state = pub2.state;
  assert.equal(cover(state, token, at(23)).status, 'revoked', 'прежняя ссылка закрыта');
  assert.equal(cover(state, pub2.publication.token, at(23)).status, 'active');
  assert.equal(code(() => revoke(state, 'C-102', pub.publication.id, at(23))), 'conflict', 'уже отозвана');
  state = revoke(state, 'C-102', pub2.publication.id, at(24));
  assert.equal(listFor(state, 'C-102', at(24))[0].status, 'revoked');
  const hist = historyOf(state, 'C-102', id);
  // идентификаторы — из одного счётчика: v4 занят публикацией b4
  assert.deepEqual(
    hist.map((h) => [h.id, h.kind, h.depth, h.current]),
    [['v2', 'draft', 0, false], ['v3', 'final', 1, false], ['v5', 'draft', 2, false], ['v6', 'final', 3, true]],
  );
  assert.deepEqual(hist[1].changes, [], 'итог зафиксирован без отличий от черновика');
  assert.deepEqual(hist[3].changes, []);
});

test('лимит попыток: пять неверных за 10 минут закрывают ссылку до конца окна', async () => {
  const r = rig();
  const { state: s0, proposalId } = await drafted();
  const fin = finalize(s0, 'C-102', proposalId, at(0));
  const pub = publish(fin.state, 'C-102', proposalId, { mode: 'password', password: 'пароль' }, { hash: r.hash, token: r.token, now: at(0) });
  const token = pub.publication.token;
  let state = pub.state;
  let left = MAX_ATTEMPTS;
  for (let i = 1; i <= MAX_ATTEMPTS; i += 1) {
    const res = unlock(state, { token, password: 'не то' }, { verify: r.verify, accessId: r.accessId, now: at(i) });
    assert.equal(res.result.status, 'wrong');
    left -= 1;
    assert.equal((res.result as { attemptsLeft: number }).attemptsLeft, left);
    state = res.state;
  }
  const locked = unlock(state, { token, password: 'пароль' }, { verify: r.verify, accessId: r.accessId, now: at(MAX_ATTEMPTS) });
  assert.equal(locked.result.status, 'locked', 'даже верный пароль не входит');
  const retry = (locked.result as { retryAfterSec: number }).retryAfterSec;
  assert.equal(retry, 6 * 60, 'блокировка — до конца 10 минут с первой неверной попытки');
  const later = unlock(state, { token, password: 'не то' }, { verify: r.verify, accessId: r.accessId, now: at(16) });
  assert.equal(later.result.status, 'wrong', 'через 10 минут после последней попытки окно начинается заново');
  assert.equal((later.result as { attemptsLeft: number }).attemptsLeft, MAX_ATTEMPTS - 1);
});

test('доступ по email: согласие обязательно, неверный адрес считается как попытка, зритель известен', async () => {
  const r = rig();
  const { state: s0, proposalId } = await drafted();
  const fin = finalize(s0, 'C-102', proposalId, at(0));
  const pub = publish(fin.state, 'C-102', proposalId, { mode: 'email', emails: 'A@Polar.example, b@polar.example' }, { hash: r.hash, token: r.token, now: at(0) });
  assert.deepEqual(pub.publication.access.emails, ['a@polar.example', 'b@polar.example']);
  assert.equal(pub.publication.access.passwordHash, null);
  const token = pub.publication.token;
  assert.equal(code(() => unlock(pub.state, { token, email: 'a@polar.example' }, { verify: r.verify, accessId: r.accessId, now: at(1) })), 'invalid', 'без согласия не входит');
  const wrong = unlock(pub.state, { token, email: 'c@polar.example', consent: true }, { verify: r.verify, accessId: r.accessId, now: at(1) });
  assert.equal(wrong.result.status, 'wrong');
  const ok = unlock(wrong.state, { token, email: ' A@POLAR.example ', consent: true }, { verify: r.verify, accessId: r.accessId, now: at(2) });
  assert.equal(ok.result.status, 'ok');
  const accessId = (ok.result as { accessId: string }).accessId;
  const state = recordEvents(ok.state, { token, accessId, sessionId: 'sess-0002', events: [{ t: 'start' }] }, at(3));
  assert.equal(firstViewer(state.events['sess-0002'].events), 'a@polar.example');
  assert.equal(analyticsOf(state, 'C-102', proposalId, at(4)).uniqueViewers, 1);
  assert.equal(code(() => publish(state, 'C-102', proposalId, { mode: 'email', emails: 'не адрес' }, { hash: r.hash, token: r.token, now: at(4) })), 'invalid');
  assert.equal(code(() => publish(state, 'C-102', proposalId, { mode: 'code' }, { hash: r.hash, token: r.token, now: at(4) })), 'invalid');
});

test('границы доверия: чужой покупатель, просроченная ссылка, событие без доступа', async () => {
  const r = rig();
  const { state: s0, proposalId } = await drafted();
  const fin = finalize(s0, 'C-102', proposalId, at(0));
  const pub = publish(fin.state, 'C-102', proposalId, { mode: 'password', password: 'пароль', expiresDays: 1 }, { hash: r.hash, token: r.token, now: at(0) });
  const state = pub.state;
  const token = pub.publication.token;
  assert.equal(code(() => saveOverrides(state, 'C-101', proposalId, {}, at(1))), 'forbidden');
  assert.equal(code(() => editorView(state, 'C-101', proposalId, at(1))), 'forbidden');
  assert.equal(code(() => historyOf(state, 'C-101', proposalId)), 'forbidden');
  assert.equal(code(() => analyticsOf(state, 'C-101', proposalId, at(1))), 'forbidden');
  assert.equal(code(() => copyToDraft(state, 'C-101', proposalId, null, at(1))), 'forbidden');
  assert.equal(code(() => revoke(state, 'C-101', pub.publication.id, at(1))), 'forbidden');
  assert.equal(code(() => saveOverrides(state, 'C-102', 'p999', {}, at(1))), 'not_found');
  assert.deepEqual(listFor(state, 'C-101', at(1)), []);
  assert.deepEqual(noticesFor(state, 'C-101'), []);

  const ok = unlock(state, { token, password: 'пароль' }, { verify: r.verify, accessId: r.accessId, now: at(1) });
  const accessId = (ok.result as { accessId: string }).accessId;
  const later = at(24 * 60 + 1);
  assert.equal(cover(ok.state, token, later).status, 'expired');
  assert.equal(unlock(ok.state, { token, password: 'пароль' }, { verify: r.verify, accessId: r.accessId, now: later }).result.status, 'expired');
  assert.equal(code(() => publicDocument(ok.state, token, accessId, later)), 'not_found');
  assert.equal(code(() => publicDocument(ok.state, token, 'acc-nope', at(2))), 'forbidden', 'без открытого доступа документа нет');
  assert.equal(code(() => recordEvents(ok.state, { token, accessId: 'acc-nope', sessionId: 'sess-0003', events: [{ t: 'hb' }] }, at(2))), 'forbidden');
  assert.equal(cover(ok.state, 'нет-такой-ссылки', at(2)).status, 'missing');
  assert.equal(code(() => recordEvents(ok.state, { token, accessId, sessionId: 'sess-0003', events: [{ t: 'cta', action: 'order', name: 'Иван', email: 'ivan@polar.example' }] }, at(2))), 'invalid', 'кнопка без согласия не проходит');
  assert.equal(code(() => recordEvents(ok.state, { token, accessId, sessionId: 'sess-0003', events: [] }, at(2))), 'invalid');
});

test('настройки: шаблон, наценка, срок — и что корпоративному клиенту наценка не нужна', async () => {
  let { state, proposalId } = await drafted('C-102');
  state = saveSettings(state, 'C-102', proposalId, { markupPct: 10, validityDays: 10 }, at(1)).state;
  const snap = state.versions.v2.snapshot;
  assert.equal(snap.markupPct, 10);
  assert.equal(
    snap.lines.every((l) => l.totalKop === Math.round(l.baseUnitKop * 1.1) * l.qty + Math.round((l.imprint?.baseSetupFeeKop ?? 0) * 1.1)),
    true,
    'наценка 10 % — на каждую строку, в целых копейках',
  );
  assert.equal(snap.lines[0].baseUnitKop, 180000, 'базовая цена не меняется');
  assert.ok(snap.validUntil !== null && snap.validUntil <= '2026-12-27', 'срок цен — не дальше 10 дней');
  assert.equal(state.versions.v2.settings.markupPct, 10);
  state = saveSettings(state, 'C-102', proposalId, { markupPct: null }, at(2)).state;
  assert.equal(state.versions.v2.snapshot.markupPct, 30, 'null — наценка профиля продавца');
  assert.equal(state.versions.v2.snapshot.totals.totalKop, 188673600, 'и итог вернулся к исходному');
  assert.equal(code(() => saveSettings(state, 'C-102', proposalId, { templateId: 'nope' }, at(3))), 'invalid');
  assert.equal(code(() => saveSettings(state, 'C-102', proposalId, { validityDays: 0 }, at(3))), 'invalid');
  assert.equal(code(() => saveSettings(state, 'C-102', proposalId, { markupPct: -1 }, at(3))), 'invalid');
  assert.equal(code(() => saveOverrides(state, 'C-102', proposalId, { items: 'x' }, at(3))), 'invalid', 'спецификацию правками не меняют');
  assert.equal(code(() => saveOverrides(state, 'C-102', proposalId, { 'item.2_dtf_300_1.description': { type: 'image', src: 'x' } }, at(3))), 'invalid');
  assert.equal(code(() => saveOverrides(state, 'C-102', proposalId, { 'item.2_dtf_300_1.name': 'x'.repeat(501) }, at(3))), 'invalid');

  const corp = await drafted('C-101');
  const c = saveSettings(corp.state, 'C-101', corp.proposalId, { markupPct: 25 }, at(1)).state;
  assert.equal(c.versions.v2.snapshot.markupPct, 0, 'корпоративный клиент — цены gifts.ru');
  assert.equal(editorView(c, 'C-101', corp.proposalId, at(2)).seller.kind, 'gifts');

  // без акций срок цен — ровно N дней от формирования
  const plain = createDraft(emptyCabinet(), await demoInput('C-102', { terms: [] }), at(0));
  assert.equal(plain.version.snapshot.validUntil, '2027-01-16');
  assert.equal(validityHorizon(plain.version.snapshot, 1), '2026-12-18');
  assert.equal(validityHorizon(plain.version.snapshot, 365), '2027-12-17');
  assert.equal(validityHorizon(plain.version.snapshot, 1000), '2027-12-17', 'потолок срока — 365 дней');
});

test('загрузки: формат по байтам, привязка к артикулу, логотип — отдельная загрузка', async () => {
  const { state: s0, proposalId } = await drafted();
  assert.throws(() => checkUpload('data:image/png;base64,AAAA'), /PNG и JPEG/);
  assert.throws(() => checkUpload('просто строка'), /разобралась/);
  assert.throws(() => checkUpload(svgDataUrl()), /PNG и JPEG/, 'SVG загрузками не принимается');
  assert.throws(() => checkUpload(pngDataUrl(8, 8)), /16/);
  assert.deepEqual(checkUpload(pngDataUrl(64, 32)), { mime: 'image/png', width: 64, height: 32 });
  const up = addAsset(s0, 'C-102', proposalId, { dataUrl: pngDataUrl(200, 200), sku: 'P-002', alt: 'Кружка в деле' }, at(1));
  assert.equal(up.image.ref, 'asset:a3');
  assert.equal(up.version.snapshot.lines.find((l) => l.sku === 'P-002')?.images.length, 1, 'загрузка стала вариантом картинки позиции');
  assert.equal(up.version.snapshot.assets.length, 1);
  assert.throws(() => { (s0.versions.v2.snapshot.assets as unknown[]).push(1); }, TypeError, 'прежняя версия не изменилась');
  const logo = addAsset(up.state, 'C-102', proposalId, { dataUrl: pngDataUrl(300, 120) }, at(2));
  assert.equal(logo.image.sku, null);
  assert.equal(logo.version.snapshot.lines.every((l) => l.images.length === (l.sku === 'P-002' ? 1 : 0)), true, 'логотип в позиции не попадает');
  const view = editorView(logo.state, 'C-102', proposalId, at(3));
  const field = (key: string) => view.doc.fields.find((f) => f.key === key);
  assert.equal(field('seller.logo')?.images?.length, 1);
  assert.equal(field('item.2_dtf_300_1.image')?.images?.length, 1);
  assert.equal(view.assets.count, 2);
  const chosen = saveOverrides(logo.state, 'C-102', proposalId, { 'item.2_dtf_300_1.image': up.image.ref, 'seller.logo': logo.image.ref }, at(4)).state;
  const v2 = editorView(chosen, 'C-102', proposalId, at(5));
  assert.equal(v2.doc.fields.find((f) => f.key === 'item.2_dtf_300_1.image')?.value, up.image.ref);
  assert.equal(v2.doc.fields.find((f) => f.key === 'item.2_dtf_300_1.image')?.overridden, true);
  assert.ok(v2.doc.html.includes('data:image/png;base64,'), 'выбранная картинка — в документе');
  assert.equal(code(() => saveOverrides(logo.state, 'C-102', proposalId, { 'item.31_none_200.image': up.image.ref }, at(4))), 'invalid', 'чужую загрузку к позиции не прикрепить');
  assert.equal(code(() => addAsset(s0, 'C-102', proposalId, { dataUrl: pngDataUrl(), sku: 'P-999' }, at(1))), 'invalid');
  assert.equal(code(() => addAsset(s0, 'C-101', proposalId, { dataUrl: pngDataUrl() }, at(1))), 'forbidden');
});

test('состояние переживает сохранение, идентификаторы ссылок — случайные и уникальные', async () => {
  const r = rig();
  const { state, proposalId } = await drafted();
  const fin = finalize(state, 'C-102', proposalId, at(0));
  const pub = publish(fin.state, 'C-102', proposalId, { mode: 'password', password: 'пароль' }, { hash: r.hash, token: randomToken, now: at(0) });
  const round = loadCabinet(JSON.parse(JSON.stringify(pub.state)));
  assert.ok(round);
  assert.deepEqual(JSON.parse(JSON.stringify(round)), JSON.parse(JSON.stringify(pub.state)));
  assert.equal(Object.isFrozen(round.versions.v3), false, 'после JSON объекты не заморожены: заморозка — страховка, на неё нельзя опираться');
  assert.equal(CABINET_KEY, 'gifts.proposals.v1');
  assert.equal(loadCabinet(null), null);
  assert.equal(loadCabinet({ version: 2 }), null);
  assert.equal(loadCabinet({ version: 1, proposals: [] }), null);
  const tokens = new Set(Array.from({ length: 50 }, randomToken));
  assert.equal(tokens.size, 50);
  assert.ok([...tokens].every((t) => /^[0-9a-f]{32}$/.test(t)));
});

test('файлы: Excel и Word из одной версии, имена по номеру КП', async () => {
  const { state: s0, proposalId } = await drafted();
  // «Каталог» — с фотографиями: в Word они уходят растром; «Документ» и «Краткий» — без картинок
  const s1 = saveSettings(s0, 'C-102', proposalId, { templateId: 'catalog' }, at(1)).state;
  const fin = finalize(s1, 'C-102', proposalId, at(2));
  const version = fin.version;
  assert.equal(fileName(version, 'pdf'), 'КП-2026-1001.pdf');
  assert.equal(fileName(s0.versions.v2, 'xlsx'), 'КП-черновик-1.xlsx');
  const xlsx = await buildFile(version, 'xlsx', () => null);
  assert.equal(xlsx.filename, 'КП-2026-1001.xlsx');
  assert.ok(zipList(xlsx.bytes).some((e) => e.name === 'xl/workbook.xml'));
  const docx = await buildFile(version, 'docx', () => null);
  assert.ok(zipList(docx.bytes).some((e) => e.name === 'word/document.xml'));
  assert.equal(zipList(docx.bytes).some((e) => e.name.startsWith('word/media/')), false, 'без растра картинок в Word нет');
  const withImages = await buildFile(version, 'docx', () => ({ bytes: pngBytes(800, 800), mime: 'image/png' }));
  assert.ok(zipList(withImages.bytes).some((e) => e.name === 'word/media/image1.png'), 'растеризованные иллюстрации — в Word');
  const doc = resolveDocument(version.snapshot, version.overrides, version.settings.templateId, version.settings);
  assert.equal('kind' in doc.seller, false, 'разрешённый документ знает только бренд и акцент продавца');
});

test('подписи для экранов и расчёт корзины: суммы — как в снимке построчно, даты и статусы — словами ядра', async () => {
  // экран «Корзина → КП» до создания черновика: наценка профиля, строки и итог — из снимка
  const snapshot = await demoSnapshot();
  const preview = previewOf(snapshot);
  assert.equal(preview.rows.length, 5);
  assert.deepEqual(preview.rows.map((r) => r.total), snapshot.lines.map((l) => fromKop(l.totalKop)), 'строки расчёта — строки снимка');
  assert.equal(preview.total, fromKop(snapshot.totals.totalKop));
  assert.equal(preview.totalLabel, formatMoney(preview.total));
  assert.equal(preview.rows[0].imprintName, snapshot.lines[0].imprint?.name);
  assert.equal(preview.rows[4].imprintName, null, 'без нанесения');
  assert.equal(preview.rows[0].qtyLabel, '300 шт.', 'количество и единица — подписью');
  assert.match(preview.note, /наценкой профиля 30 %/);
  assert.equal(preview.dateLabel, formatDateRu(DATE));
  const corp = previewOf(await demoSnapshot('C-101'));
  assert.equal(corp.markupPct, 0);
  assert.match(corp.note, /без наценки/, 'корпоративному клиенту — цены gifts.ru');

  // список и конструктор: рядом с каждым числом — готовая подпись
  const { state, proposalId } = await drafted();
  const item = listFor(state, 'C-102', at(0))[0];
  assert.equal(item.statusLabel, 'Черновик');
  assert.equal(item.totalLabel, formatMoney(item.total));
  assert.equal(item.itemsLabel, 'позиций');
  assert.equal(item.qtyLabel, `1${NBSP}350 шт.`);
  assert.equal(item.templateName, 'Документ');
  assert.equal(item.lastViewedAtLabel, '', 'просмотров не было');
  assert.equal(proposalsCountLabel(1), '1 предложение');
  assert.equal(proposalsCountLabel(3), '3 предложения');
  assert.equal(proposalsCountLabel(7), '7 предложений');
  const view = editorView(state, 'C-102', proposalId, at(0));
  assert.equal(view.prices.totalLabel, item.totalLabel, 'список и конструктор печатают одну сумму');
  assert.equal(view.prices.markupLabel, formatMoney(view.prices.total - view.prices.baseTotal));
  assert.equal(view.prices.validUntilLabel, formatDateRu(view.prices.validUntil!));
  assert.equal(view.updatedAtLabel, item.updatedAtLabel);
  const corporate = await drafted('C-101');
  const corpView = editorView(corporate.state, 'C-101', corporate.proposalId, at(0));
  assert.equal(corpView.prices.markupPct, 0);
  assert.equal(corpView.prices.markupLabel, '', 'без наценки подписи нет');
  assert.equal(corpView.prices.totalLabel, corpView.prices.baseTotalLabel, 'корпоративному клиенту — цены gifts.ru');
});
