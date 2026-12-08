// Сценарий корзины: чистый автомат состояния, без HTTP и хранилища. Сервис модуля
// хранит состояние сценария (в PostgreSQL), а переходы считает этот код — поэтому
// сценарий проверяется тестами как обычная функция.
//
// Сценарий по требованиям:
//   • все макеты прошли проверку → оформление заказа разрешено, макеты присоединяются;
//   • есть несоответствия → оформление запрещено, клиент выбирает одно из двух:
//       — «сохранить корзину без макета»: макеты с ошибками снимаются, корзина остаётся,
//         проверку можно запустить снова (новый файл или тот же) — сценарий повторяется
//         целиком, счётчик попыток растёт;
//       — «оформить заказ с доработкой макета»: только с согласием на условия доработки
//         (версия условий фиксируется), заказ уходит дизайнерам поставщика вместе
//         с макетами и отчётами.

import type { LayoutIssue } from './types.ts';

export type LayoutSource = 'upload' | 'library';
export type DecisionKind = 'save-without-layout' | 'order-with-revision';
export type PermitMode = 'clean' | 'revision' | 'no-layout';
export type ScenarioStatus = 'open' | 'completed';

export const SCENARIO_DECISIONS: DecisionKind[] = ['save-without-layout', 'order-with-revision'];

export type ScenarioErrorCode =
  | 'scenario-not-found'
  | 'line-not-found'
  | 'nothing-failing'
  | 'terms-mismatch'
  | 'permit-invalid'
  | 'scenario-completed';

export class ScenarioError extends Error {
  code: ScenarioErrorCode;
  constructor(code: ScenarioErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// Итог проверки одной строки: без полного отчёта — отчёт лежит в проверке модуля.
export interface LineCheck {
  checkId: string;
  ok: boolean;
  issues: LayoutIssue[];
  presetId: string;
  presetVersion: number;
  presetFingerprint: string;
  checkedAt: string;
}

export interface AttachedLayout {
  state: 'attached';
  layoutId: string; // SHA-256 содержимого (Git-метод)
  fileName: string;
  source: LayoutSource;
  check: LineCheck;
}

// Макет снят решением «сохранить корзину без макета». Последний отчёт сохраняется:
// клиент видит, что исправить, и может запустить проверку снова.
export interface DetachedLayout {
  state: 'detached';
  layoutId: string;
  fileName: string;
  source: LayoutSource;
  lastCheck: LineCheck;
  detachedAt: string;
}

export type LineLayout = { state: 'none' } | AttachedLayout | DetachedLayout;

export interface ScenarioLine {
  lineId: string; // идентификатор строки корзины сайта
  presetId: string;
  layout: LineLayout;
}

export interface ScenarioLineInput {
  lineId: string;
  presetId: string;
}

export interface RevisionAgreement {
  termsVersion: number;
  termsFingerprint: string;
  customerId: string | null;
  agreedAt: string;
}

export interface DecisionRecord {
  kind: DecisionKind;
  at: string;
  iteration: number; // попытка, на которой принято решение
  lines: Array<{ lineId: string; presetId: string; layoutId: string }>;
  agreement?: RevisionAgreement; // у «оформить с доработкой» — запись о согласии
}

// Разрешение на оформление: сайт передаёт token при завершении сценария.
export interface Permit {
  token: string;
  mode: PermitMode;
  issuedAt: string;
  iteration: number;
  lines: Array<{ lineId: string; presetId: string; layoutId: string; checkId: string; needsRevision: boolean }>;
  agreement?: RevisionAgreement;
}

export interface Scenario {
  id: string;
  cartId: string; // идентификатор корзины сайта
  customerId: string | null;
  iteration: number; // номер прохода сценария: растёт после «сохранить без макета»
  status: ScenarioStatus;
  lines: ScenarioLine[];
  decisions: DecisionRecord[];
  permit: Permit | null; // действует, пока состав строк и макеты не изменились
  orderId: string | null;
  createdAt: string;
  updatedAt: string;
}

const NO_LAYOUT: LineLayout = { state: 'none' };

export function createScenario(input: {
  id: string;
  cartId: string;
  customerId?: string | null;
  lines: ScenarioLineInput[];
  now: string;
}): Scenario {
  return {
    id: input.id,
    cartId: input.cartId,
    customerId: input.customerId ?? null,
    iteration: 1,
    status: 'open',
    lines: input.lines.map((l) => ({ lineId: l.lineId, presetId: l.presetId, layout: NO_LAYOUT })),
    decisions: [],
    permit: null,
    orderId: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

// Завершённый сценарий — история заказа: его нельзя менять. Новая работа с корзиной
// начинается новым сценарием (сервис открывает его по cartId).
const assertOpen = (s: Scenario): void => {
  if (s.status === 'completed') {
    throw new ScenarioError('scenario-completed', `Сценарий уже завершён заказом ${s.orderId ?? ''}`.trim());
  }
};

const isAttached = (l: ScenarioLine): l is ScenarioLine & { layout: AttachedLayout } =>
  l.layout.state === 'attached';

export const attachedLines = (s: Scenario): Array<ScenarioLine & { layout: AttachedLayout }> =>
  s.lines.filter(isAttached);

export const failingLines = (s: Scenario): Array<ScenarioLine & { layout: AttachedLayout }> =>
  attachedLines(s).filter((l) => !l.layout.check.ok);

// Состав корзины изменился: новые строки, удалённые, другая технология в строке.
// Макеты строк сохраняются; проверку устаревших макетов сервис обновляет отдельно.
export function syncLines(s: Scenario, inputs: ScenarioLineInput[], now: string): Scenario {
  assertOpen(s);
  const seen = new Set<string>();
  const lines = inputs
    .filter((input) => {
      if (seen.has(input.lineId)) return false; // дубль строки — берём первое вхождение
      seen.add(input.lineId);
      return true;
    })
    .map((input) => {
      const existing = s.lines.find((l) => l.lineId === input.lineId);
      if (!existing) return { lineId: input.lineId, presetId: input.presetId, layout: NO_LAYOUT };
      return existing.presetId === input.presetId ? existing : { ...existing, presetId: input.presetId };
    });
  const changed =
    lines.length !== s.lines.length || lines.some((l, i) => l !== s.lines[i]);
  if (!changed) return s;
  return { ...s, lines, permit: null, updatedAt: now };
}

function withLine(s: Scenario, lineId: string, layout: LineLayout, now: string): Scenario {
  assertOpen(s);
  let found = false;
  const lines = s.lines.map((l) => {
    if (l.lineId !== lineId) return l;
    found = true;
    return { ...l, layout };
  });
  if (!found) throw new ScenarioError('line-not-found', `В сценарии нет строки ${lineId}`);
  return { ...s, lines, permit: null, updatedAt: now };
}

export function setLineLayout(s: Scenario, lineId: string, layout: LineLayout, now: string): Scenario {
  return withLine(s, lineId, layout, now);
}

// Обновление отчёта прикреплённого макета (пресет изменили — проверка повторена тем же
// содержимым). Отчёт в разрешении должен совпадать с отчётом в заказе, поэтому после
// обновления разрешение выдаётся заново — resolve всегда идёт после обновления.
export function refreshLineCheck(s: Scenario, lineId: string, check: LineCheck, now: string): Scenario {
  assertOpen(s);
  const line = s.lines.find((l) => l.lineId === lineId);
  if (!line) throw new ScenarioError('line-not-found', `В сценарии нет строки ${lineId}`);
  if (line.layout.state !== 'attached' || line.layout.check.checkId === check.checkId) return s;
  return {
    ...s,
    lines: s.lines.map((l) =>
      l.lineId === lineId && l.layout.state === 'attached' ? { ...l, layout: { ...l.layout, check } } : l,
    ),
    permit: null,
    updatedAt: now,
  };
}

// «Сохранить корзину без макета»: макеты с несоответствиями снимаются, строка остаётся.
// Проход сценария завершён — следующая проверка макета идёт новой попыткой.
export function saveWithoutLayout(s: Scenario, now: string): Scenario {
  assertOpen(s);
  const failing = failingLines(s);
  if (!failing.length) {
    throw new ScenarioError('nothing-failing', 'Нет макетов с несоответствиями — корзина уже готова к оформлению');
  }
  const byLine = new Map(failing.map((l) => [l.lineId, l.layout]));
  const decision: DecisionRecord = {
    kind: 'save-without-layout',
    at: now,
    iteration: s.iteration,
    lines: failing.map((l) => ({ lineId: l.lineId, presetId: l.presetId, layoutId: l.layout.layoutId })),
  };
  return {
    ...s,
    iteration: s.iteration + 1,
    permit: null,
    decisions: [...s.decisions, decision],
    updatedAt: now,
    lines: s.lines.map((l) => {
      const a = byLine.get(l.lineId);
      if (!a) return l;
      return {
        ...l,
        layout: {
          state: 'detached',
          layoutId: a.layoutId,
          fileName: a.fileName,
          source: a.source,
          lastCheck: a.check,
          detachedAt: now,
        },
      };
    }),
  };
}

const permitLines = (s: Scenario): Permit['lines'] =>
  attachedLines(s).map((l) => ({
    lineId: l.lineId,
    presetId: l.presetId,
    layoutId: l.layout.layoutId,
    checkId: l.layout.check.checkId,
    needsRevision: !l.layout.check.ok,
  }));

// «Оформить заказ с доработкой макета»: разрешение выдаётся только с действующим
// согласием на условия доработки — версия, которую клиент видел, должна совпадать
// с текущей. Согласие фиксируется в сценарии и уходит в заказ.
export function orderWithRevision(
  s: Scenario,
  input: { termsVersion: number; termsFingerprint: string; currentTermsVersion: number; token: string },
  now: string,
): Scenario {
  assertOpen(s);
  if (!failingLines(s).length) {
    throw new ScenarioError('nothing-failing', 'Макеты прошли проверку — доработка не требуется');
  }
  if (input.termsVersion !== input.currentTermsVersion) {
    throw new ScenarioError('terms-mismatch', 'Условия доработки макета изменились — прочтите их заново и подтвердите согласие');
  }
  const agreement: RevisionAgreement = {
    termsVersion: input.termsVersion,
    termsFingerprint: input.termsFingerprint,
    customerId: s.customerId,
    agreedAt: now,
  };
  const decision: DecisionRecord = {
    kind: 'order-with-revision',
    at: now,
    iteration: s.iteration,
    lines: failingLines(s).map((l) => ({ lineId: l.lineId, presetId: l.presetId, layoutId: l.layout.layoutId })),
    agreement,
  };
  return {
    ...s,
    decisions: [...s.decisions, decision],
    updatedAt: now,
    permit: {
      token: input.token,
      mode: 'revision',
      issuedAt: now,
      iteration: s.iteration,
      lines: permitLines(s),
      agreement,
    },
  };
}

// Разрешение на обычное оформление: макеты прошли проверку (или их нет).
export function issueCleanPermit(s: Scenario, token: string, now: string): Scenario {
  assertOpen(s);
  if (failingLines(s).length) {
    throw new ScenarioError('nothing-failing', 'Есть макеты с несоответствиями — оформление запрещено');
  }
  const mode: PermitMode = attachedLines(s).length ? 'clean' : 'no-layout';
  return { ...s, updatedAt: now, permit: { token, mode, issuedAt: now, iteration: s.iteration, lines: permitLines(s) } };
}

// Сайт оформил свой заказ: сценарий закрывается за этим заказом. Повтор того же
// завершения (ретрай после таймаута) идемпотентен; другой заказ — ошибка.
export function completeScenario(s: Scenario, input: { token: string; orderId: string }, now: string): Scenario {
  if (s.status === 'completed') {
    if (s.permit?.token === input.token && s.orderId === input.orderId) return s;
    throw new ScenarioError('scenario-completed', `Сценарий уже завершён заказом ${s.orderId ?? ''}`.trim());
  }
  if (!s.permit || s.permit.token !== input.token) {
    throw new ScenarioError('permit-invalid', 'Разрешение на оформление не действует — повторите проверку макетов');
  }
  return { ...s, status: 'completed', orderId: input.orderId, updatedAt: now };
}

// Слой нанесения строк заказа: макет, источник и отчёт на момент оформления.
export interface LineImprint {
  lineId: string;
  presetId: string;
  layoutId: string;
  fileName: string;
  source: LayoutSource;
  check: LineCheck;
  needsRevision: boolean;
}

export const imprintsOf = (s: Scenario): LineImprint[] =>
  attachedLines(s).map((l) => ({
    lineId: l.lineId,
    presetId: l.presetId,
    layoutId: l.layout.layoutId,
    fileName: l.layout.fileName,
    source: l.layout.source,
    check: l.layout.check,
    needsRevision: !l.layout.check.ok,
  }));

export interface ScenarioVerdict {
  blocked: boolean;
  iteration: number;
  failing: Array<{ lineId: string; presetId: string; layoutId: string; fileName: string; issues: LayoutIssue[] }>;
  attached: number;
  detached: number;
  options: DecisionKind[];
}

export function scenarioVerdict(s: Scenario): ScenarioVerdict {
  const failing = failingLines(s);
  const blocked = failing.length > 0;
  return {
    blocked,
    iteration: s.iteration,
    failing: failing.map((l) => ({
      lineId: l.lineId,
      presetId: l.presetId,
      layoutId: l.layout.layoutId,
      fileName: l.layout.fileName,
      issues: l.layout.check.issues,
    })),
    attached: attachedLines(s).length,
    detached: s.lines.filter((l) => l.layout.state === 'detached').length,
    options: blocked ? [...SCENARIO_DECISIONS] : [],
  };
}
