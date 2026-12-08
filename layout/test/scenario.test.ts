// Сценарий корзины — исполняемая спецификация требований:
//   всё хорошо → оформление разрешено с макетом;
//   ошибки → «сохранить корзину без макета» (с повторным запуском проверки — полный
//   повтор сценария) или «оформить заказ с доработкой» (только с согласием на условия).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENARIO_DECISIONS,
  ScenarioError,
  completeScenario,
  createScenario,
  failingLines,
  imprintsOf,
  issueCleanPermit,
  orderWithRevision,
  refreshLineCheck,
  saveWithoutLayout,
  scenarioVerdict,
  setLineLayout,
  syncLines,
} from '../src/scenario.ts';
import type { AttachedLayout, LineCheck, Scenario } from '../src/scenario.ts';

const T0 = '2026-12-07T10:00:00.000Z';
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

const check = (id: string, ok: boolean, presetId = 'SH'): LineCheck => ({
  checkId: id,
  ok,
  issues: ok ? [] : [{ id: 'fonts-not-curves', severity: 'error', message: 'Шрифты не переведены в кривые: Helvetica' }],
  presetId,
  presetVersion: 1,
  presetFingerprint: 'abc',
  checkedAt: T0,
});

const attached = (layoutId: string, c: LineCheck, fileName = `${layoutId}.pdf`): AttachedLayout => ({
  state: 'attached',
  layoutId,
  fileName,
  source: 'upload',
  check: c,
});

function opened(): Scenario {
  return createScenario({
    id: 'sc-1',
    cartId: 'cart-1',
    customerId: 'C-100',
    lines: [
      { lineId: 'L1', presetId: 'SH' },
      { lineId: 'L2', presetId: 'DTF' },
    ],
    now: T0,
  });
}

const code = (e: unknown): string => (e as ScenarioError).code;

test('новый сценарий: строки без макетов, оформление не заблокировано, попытка 1', () => {
  const s = opened();
  const v = scenarioVerdict(s);
  assert.equal(v.blocked, false);
  assert.equal(v.iteration, 1);
  assert.deepEqual(v.options, []);
  assert.equal(s.status, 'open');
  assert.equal(s.permit, null);
});

test('всё хорошо: макет прошёл проверку → оформление разрешено с присоединённым макетом', () => {
  let s = setLineLayout(opened(), 'L1', attached('aaa', check('c-aaa', true)), at(1));
  assert.equal(scenarioVerdict(s).blocked, false);
  s = issueCleanPermit(s, 'tok-1', at(2));
  assert.equal(s.permit?.mode, 'clean');
  assert.deepEqual(s.permit?.lines, [{ lineId: 'L1', presetId: 'SH', layoutId: 'aaa', checkId: 'c-aaa', needsRevision: false }]);
  assert.deepEqual(imprintsOf(s), [
    { lineId: 'L1', presetId: 'SH', layoutId: 'aaa', fileName: 'aaa.pdf', source: 'upload', check: check('c-aaa', true), needsRevision: false },
  ]);
  const done = completeScenario(s, { token: 'tok-1', orderId: 'ORD-1001' }, at(3));
  assert.equal(done.status, 'completed');
  assert.equal(done.orderId, 'ORD-1001');
});

test('ошибки: оформление запрещено, клиенту — ровно два варианта', () => {
  const s = setLineLayout(opened(), 'L1', attached('bad', check('c-bad', false)), at(1));
  const v = scenarioVerdict(s);
  assert.equal(v.blocked, true);
  assert.deepEqual(v.options, SCENARIO_DECISIONS);
  assert.deepEqual(v.options, ['save-without-layout', 'order-with-revision']);
  assert.equal(v.failing[0].lineId, 'L1');
  assert.equal(v.failing[0].issues[0].id, 'fonts-not-curves');
  assert.throws(() => issueCleanPermit(s, 'tok', at(2)), (e) => code(e) === 'nothing-failing');
});

test('«сохранить корзину без макета»: макет снят, отчёт сохранён, сценарий не блокирует', () => {
  const s0 = setLineLayout(opened(), 'L1', attached('bad', check('c-bad', false)), at(1));
  const s1 = saveWithoutLayout(s0, at(2));
  assert.equal(s1.iteration, 2, 'следующая проверка — новая попытка');
  assert.equal(s1.lines[0].layout.state, 'detached');
  const d = s1.lines[0].layout;
  assert.ok(d.state === 'detached');
  assert.equal(d.layoutId, 'bad');
  assert.equal(d.lastCheck.checkId, 'c-bad', 'последний отчёт сохранён — клиент видит, что исправить');
  assert.equal(d.detachedAt, at(2));
  assert.deepEqual(s1.decisions, [
    { kind: 'save-without-layout', at: at(2), iteration: 1, lines: [{ lineId: 'L1', presetId: 'SH', layoutId: 'bad' }] },
  ]);
  assert.equal(scenarioVerdict(s1).blocked, false);
  assert.equal(scenarioVerdict(s1).detached, 1);
  // проходящие макеты остаются на месте
  const s = setLineLayout(s1, 'L2', attached('good', check('c-good', true)), at(3));
  assert.equal(scenarioVerdict(s).attached, 1);
  assert.deepEqual(imprintsOf(s).map((i) => i.lineId), ['L2']);
});

test('«нечего снимать»: без макетов с ошибками решение недоступно', () => {
  assert.throws(() => saveWithoutLayout(opened(), at(1)), (e) => code(e) === 'nothing-failing');
  const clean = setLineLayout(opened(), 'L1', attached('ok', check('c-ok', true)), at(1));
  assert.throws(() => saveWithoutLayout(clean, at(2)), (e) => code(e) === 'nothing-failing');
});

test('полный повтор сценария: исправленный макет снова проходит весь путь', () => {
  // попытка 1: плохо → сохранили без макета
  const s1 = saveWithoutLayout(setLineLayout(opened(), 'L1', attached('bad', check('c1', false)), at(1)), at(2));
  // попытка 2: загрузили исправленный — снова проверка
  const s2 = setLineLayout(s1, 'L1', attached('fixed', check('c2', true)), at(2));
  assert.equal(scenarioVerdict(s2).iteration, 2);
  assert.equal(scenarioVerdict(s2).blocked, false);
  const s3 = issueCleanPermit(s2, 'tok', at(3));
  assert.equal(s3.permit?.lines[0].layoutId, 'fixed');
  // а если исправленный снова с ошибками — сценарий повторяется: те же два варианта
  const again = setLineLayout(s2, 'L1', attached('bad2', check('c3', false)), at(4));
  assert.equal(scenarioVerdict(again).blocked, true);
  assert.deepEqual(scenarioVerdict(again).options, SCENARIO_DECISIONS);
  const s4 = saveWithoutLayout(again, at(5));
  assert.equal(s4.iteration, 3);
  assert.equal(s4.decisions.length, 2);
});

test('тот же файл можно проверить повторно: снятый макет возвращается на строку', () => {
  const s1 = saveWithoutLayout(setLineLayout(opened(), 'L1', attached('bad', check('c1', false)), at(1)), at(2));
  const d = s1.lines[0].layout;
  assert.ok(d.state === 'detached');
  const s2 = setLineLayout(s1, 'L1', attached(d.layoutId, d.lastCheck, d.fileName), at(2));
  assert.equal(scenarioVerdict(s2).blocked, true, 'файл не изменился — результат тот же');
});

test('«оформить с доработкой»: только с согласием на действующую версию условий', () => {
  const blocked = setLineLayout(opened(), 'L1', attached('bad', check('c-bad', false)), at(1));
  assert.throws(
    () => orderWithRevision(blocked, { termsVersion: 1, termsFingerprint: 't1', currentTermsVersion: 2, token: 'tok' }, at(2)),
    (e) => code(e) === 'terms-mismatch',
  );
  const s = orderWithRevision(blocked, { termsVersion: 2, termsFingerprint: 'ffff', currentTermsVersion: 2, token: 'tok' }, at(2));
  assert.equal(s.permit?.mode, 'revision');
  assert.equal(s.permit?.token, 'tok');
  assert.deepEqual(s.permit?.agreement, { termsVersion: 2, termsFingerprint: 'ffff', customerId: 'C-100', agreedAt: at(2) });
  assert.equal(s.permit?.lines[0].needsRevision, true);
  assert.equal(s.decisions[0].kind, 'order-with-revision');
  assert.equal(s.decisions[0].agreement?.termsVersion, 2);
  // макет остаётся присоединённым — он уйдёт дизайнерам вместе с отчётом
  assert.equal(s.lines[0].layout.state, 'attached');
  assert.equal(failingLines(s).length, 1);
  assert.equal(imprintsOf(s)[0].needsRevision, true);
  const done = completeScenario(s, { token: 'tok', orderId: 'ORD-1002' }, at(3));
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.permit?.agreement, s.permit?.agreement);
});

test('«оформить с доработкой» без ошибок недоступно', () => {
  assert.throws(
    () => orderWithRevision(opened(), { termsVersion: 1, termsFingerprint: 'f', currentTermsVersion: 1, token: 't' }, at(1)),
    (e) => code(e) === 'nothing-failing',
  );
});

test('разрешение аннулируется при любом изменении строк и макетов', () => {
  const s0 = issueCleanPermit(opened(), 'tok', at(1));
  assert.ok(s0.permit);
  const changedPreset = syncLines(s0, [{ lineId: 'L1', presetId: 'DTF' }, { lineId: 'L2', presetId: 'DTF' }], at(2));
  assert.equal(changedPreset.permit, null, 'смена технологии в строке требует новой проверки');
  const s1 = issueCleanPermit(changedPreset, 'tok2', at(3));
  assert.equal(syncLines(s1, [{ lineId: 'L1', presetId: 'DTF' }, { lineId: 'L2', presetId: 'DTF' }], at(4)), s1, 'без изменений — тот же объект');
  const s2 = setLineLayout(s1, 'L2', attached('x', check('c', true)), at(5));
  assert.equal(s2.permit, null);
  const s3 = setLineLayout(s2, 'L2', { state: 'none' }, at(6));
  assert.equal(s3.lines[1].layout.state, 'none');
});

test('завершение сценария: чужой токен отвергается, повтор того же — идемпотентен', () => {
  const s = issueCleanPermit(opened(), 'tok', at(1));
  assert.throws(() => completeScenario(s, { token: 'wrong', orderId: 'ORD-1' }, at(2)), (e) => code(e) === 'permit-invalid');
  const done = completeScenario(s, { token: 'tok', orderId: 'ORD-1' }, at(2));
  assert.equal(completeScenario(done, { token: 'tok', orderId: 'ORD-1' }, at(3)), done);
  assert.throws(() => completeScenario(done, { token: 'tok', orderId: 'ORD-2' }, at(3)), (e) => code(e) === 'scenario-completed');
  // завершённый сценарий — история: менять его нельзя
  assert.throws(() => setLineLayout(done, 'L1', attached('a', check('c', true)), at(3)), (e) => code(e) === 'scenario-completed');
  assert.throws(() => syncLines(done, [], at(3)), (e) => code(e) === 'scenario-completed');
  assert.throws(() => saveWithoutLayout(done, at(3)), (e) => code(e) === 'scenario-completed');
});

test('синхронизация корзины: новые строки, удалённые, дубль строки', () => {
  const s0 = setLineLayout(opened(), 'L1', attached('a', check('c', true)), at(1));
  const s1 = syncLines(s0, [{ lineId: 'L2', presetId: 'DTF' }, { lineId: 'L3', presetId: 'UV' }, { lineId: 'L3', presetId: 'UV' }], at(2));
  assert.deepEqual(s1.lines.map((l) => l.lineId), ['L2', 'L3'], 'L1 удалён из корзины — из сценария тоже');
  assert.equal(s1.lines[1].layout.state, 'none');
  assert.equal(s1.lines[1].presetId, 'UV', 'дубль строки не меняет технологию');
});

test('устаревший отчёт обновляется на месте: пресет изменили — тот же макет перепроверен', () => {
  const s0 = issueCleanPermit(setLineLayout(opened(), 'L1', attached('a', check('c-v1', true)), at(1)), 'tok', at(1));
  const s1 = refreshLineCheck(s0, 'L1', check('c-v2', false), at(2));
  assert.equal(s1.lines[0].layout.state === 'attached' && s1.lines[0].layout.check.checkId, 'c-v2');
  assert.equal(s1.permit, null, 'разрешение по старому отчёту не действует');
  assert.equal(scenarioVerdict(s1).blocked, true);
  assert.equal(refreshLineCheck(s1, 'L1', check('c-v2', false), at(3)), s1, 'тот же отчёт — ничего не меняется');
  assert.throws(() => refreshLineCheck(s1, 'нет-строки', check('c', true), at(3)), (e) => code(e) === 'line-not-found');
  assert.throws(() => setLineLayout(opened(), 'нет-строки', { state: 'none' }, at(1)), (e) => code(e) === 'line-not-found');
});

test('без единого макета: оформление разрешено в режиме «без макетов»', () => {
  const s = issueCleanPermit(opened(), 'tok', at(1));
  assert.equal(s.permit?.mode, 'no-layout');
  assert.deepEqual(imprintsOf(s), []);
});
