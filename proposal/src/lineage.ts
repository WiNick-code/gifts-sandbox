// Линия развития КП: черновик → итог → копия (снова черновик) → итог …
//
// Копия итогового начинается со снимка родителя — обновление цен в ней отдельное действие,
// иначе в истории смешаются правки покупателя и то, что изменилось само.

import type { Overrides, ProposalVersion, Snapshot } from './types.ts';
import { fromKop } from '../../engine/src/money.ts';
import { diffOverrideKeys } from './overrides.ts';

// Глубокая заморозка — приём снимка заказа движка (engine/src/order.ts): итог нельзя изменить
// даже случайно, передав объект дальше.
export function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value as Record<string, unknown>).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}

export function newVersion(init: ProposalVersion): ProposalVersion {
  return freezeDeep({ ...init });
}

// Копия итогового: новый черновик того же предложения со снимком и правками родителя.
export function copyVersion(parent: ProposalVersion, id: string, createdAt: string, createdBy: string): ProposalVersion {
  if (parent.kind !== 'final') throw new Error('Копировать можно только итоговое КП');
  return newVersion({
    id,
    kind: 'draft',
    parentId: parent.id,
    proposalId: parent.proposalId,
    number: null,
    createdAt,
    createdBy,
    snapshot: parent.snapshot,
    overrides: { ...parent.overrides },
    settings: { ...parent.settings, number: '' },
  });
}

export interface VersionChange {
  key: string;
  label: string;
  before: string;
  after: string;
}

const kopMoney = (kop: number): string => `${fromKop(kop).toLocaleString('ru-RU')} ₽`;
const richText = (v: Overrides[string] | undefined): string => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  return v.content
    .map((b) => ('items' in b ? b.items.map((it) => it.map((n) => n.text).join('')).join(' / ') : b.content.map((n) => n.text).join('')))
    .join(' ');
};

const WHAT: Record<string, string> = { name: 'наименование', description: 'описание', image: 'фотография' };
const LABELS: Record<string, string> = {
  'seller.brand': 'Подпись продавца',
  'seller.contacts': 'Контакты',
  'seller.logo': 'Логотип',
  'doc.intro': 'Вступительный текст',
  'doc.terms': 'Условия',
};

function labelOf(snapshot: Snapshot, key: string): string {
  const m = key.match(/^item\.(.+)\.(name|description|image)$/);
  if (m) {
    const line = snapshot.lines.find((l) => l.lineId === m[1]);
    return `Позиция ${line?.position ?? '?'}${line ? ` «${line.name}»` : ''}: ${WHAT[m[2]] ?? m[2]}`;
  }
  return LABELS[key] ?? key;
}

// Что изменилось от версии a к версии b: состав позиций, цены, количество, правки и настройки.
export function diffVersions(a: ProposalVersion, b: ProposalVersion): VersionChange[] {
  const changes: VersionChange[] = [];
  const prevLines = new Map(a.snapshot.lines.map((l) => [l.lineId, l]));
  const nextLines = new Map(b.snapshot.lines.map((l) => [l.lineId, l]));
  for (const [id, line] of nextLines) {
    const prev = prevLines.get(id);
    const label = `Позиция ${line.position} «${line.name}»`;
    if (!prev) changes.push({ key: `line.${id}`, label, before: '', after: 'позиция добавлена' });
    else if (prev.unitKop !== line.unitKop) {
      changes.push({ key: `line.${id}.price`, label: `${label}: цена`, before: kopMoney(prev.unitKop), after: kopMoney(line.unitKop) });
    } else if (prev.qty !== line.qty) {
      changes.push({ key: `line.${id}.qty`, label: `${label}: количество`, before: String(prev.qty), after: String(line.qty) });
    }
  }
  for (const [id, line] of prevLines) {
    if (!nextLines.has(id)) changes.push({ key: `line.${id}`, label: `Позиция «${line.name}»`, before: 'позиция', after: 'удалена' });
  }
  for (const key of diffOverrideKeys(a.overrides, b.overrides)) {
    changes.push({
      key: `override.${key}`,
      label: labelOf(b.snapshot, key),
      before: richText(a.overrides[key]) || '(из карточки товара)',
      after: richText(b.overrides[key]) || '(из карточки товара)',
    });
  }
  if (a.settings.templateId !== b.settings.templateId) {
    changes.push({ key: 'settings.templateId', label: 'Шаблон', before: a.settings.templateId, after: b.settings.templateId });
  }
  if (a.snapshot.markupPct !== b.snapshot.markupPct) {
    changes.push({ key: 'settings.markupPct', label: 'Наценка', before: `${a.snapshot.markupPct} %`, after: `${b.snapshot.markupPct} %` });
  }
  if (a.snapshot.date !== b.snapshot.date) {
    changes.push({ key: 'snapshot.date', label: 'Дата формирования', before: a.snapshot.date, after: b.snapshot.date });
  }
  return changes;
}

export interface LineageNode {
  version: ProposalVersion;
  children: LineageNode[];
}

// Дерево версий: корни — версии без родителя в этом наборе (первый черновик предложения).
export function lineageTree(versions: ProposalVersion[]): LineageNode[] {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const nodes = new Map<string, LineageNode>(versions.map((v) => [v.id, { version: v, children: [] }]));
  const roots: LineageNode[] = [];
  for (const v of [...versions].sort((x, y) => x.createdAt.localeCompare(y.createdAt))) {
    const node = nodes.get(v.id) as LineageNode;
    const parent = v.parentId ? nodes.get(v.parentId) : undefined;
    if (parent && parent !== node && !isDescendant(node, parent)) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function isDescendant(node: LineageNode, candidate: LineageNode): boolean {
  const stack = [candidate];
  while (stack.length) {
    const n = stack.pop() as LineageNode;
    if (n === node) return true;
    stack.push(...n.children);
  }
  return false;
}
