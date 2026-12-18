// Ответы «API» кабинета: то, что получают список КП, конструктор, история и аналитика.
// Сервер отдаёт эти объекты JSON-ом, статическая страница использует их прямо — состав полей
// один, поэтому экраны статического зеркала и Next-прототипа показывают одно и то же.
// Наружу (публичная страница) отсюда ничего не идёт — там cabinet.ts: cover / publicDocument.

import type { LineageNode, VersionChange } from './lineage.ts';
import type { AnalyticsEvent, ProposalSettings, ProposalVersion, RichDoc, Snapshot, SnapshotImage, Template } from './types.ts';
import type { DocxImage } from './docx.ts';
import type { CabinetState, DownloadFormat, Notice, ProposalRecord, ProposalStatus, PublicationRecord } from './cabinet.ts';
import { CabinetError, MAX_ASSETS } from './cabinet.ts';
import { fromKop } from '../../engine/src/money.ts';
import { formatDateRu, formatDateTimeRu } from './date.ts';
import { formatInt, formatMoney, pluralRu } from './text.ts';
import { plainToRich } from './rich.ts';
import { TEMPLATES, templateHasField } from './templates.ts';
import { imagesForKey } from './overrides.ts';
import { resolveDocument } from './resolve.ts';
import { renderHtml } from './html.ts';
import { KP_CSS } from './kp-css.ts';
import { summarizeEvents } from './analytics.ts';
import { diffVersions, lineageTree } from './lineage.ts';
import { buildXlsx } from './xlsx.ts';
import { buildDocx } from './docx.ts';
import { dataUrlToBytes } from './image.ts';
import { formatDuration } from './analytics.ts';

// Подписи рядом с числами (totalLabel, updatedAtLabel…) страницы печатает как есть: правила
// русского форматирования живут в ядре, а не в каждой странице — статическая и Next
// показывают одно и то же. Само число остаётся рядом, если странице нужно сравнить или пересчитать.
export const STATUS_LABEL: Record<ProposalStatus, string> = {
  draft: 'Черновик',
  final: 'Итог',
  published: 'Опубликовано',
  viewed: 'Просмотрено',
  approved: 'Согласовано',
  ordered: 'Запрос заказа',
  revoked: 'Отозвано',
};

const vwMs = (v: unknown): number => {
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? 0 : t;
};
const vwActive = (p: PublicationRecord, now: string): boolean => p.status === 'active' && !(p.expiresAt && vwMs(p.expiresAt) <= vwMs(now));
const vwSessions = (state: CabinetState, publicationIds: string[]): Record<string, AnalyticsEvent[]> =>
  Object.fromEntries(Object.entries(state.events).filter(([, log]) => publicationIds.includes(log.publicationId)).map(([id, log]) => [id, log.events]));
const vwNotices = (state: CabinetState, publicationIds: string[]): Notice[] => state.notices.filter((n) => publicationIds.includes(n.publicationId));
const vwProposal = (state: CabinetState, customerId: string, proposalId: string): ProposalRecord => {
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) throw new CabinetError('not_found', 'КП не найдено');
  if (proposal.ownerId !== customerId) throw new CabinetError('forbidden', 'Это КП принадлежит другому покупателю');
  return proposal;
};

// Статус предложения складывается из текущей версии и её ссылки: черновик → итог → опубликовано →
// просмотрено → согласовано / запрос заказа; ссылку могли отозвать.
export function statusOf(state: CabinetState, proposal: ProposalRecord, now: string): ProposalStatus {
  const current = state.versions[proposal.currentVersionId];
  if (!current || current.kind === 'draft') return 'draft';
  const pubs = state.publications.filter((p) => p.proposalId === proposal.id && p.versionId === current.id);
  const active = pubs.find((p) => vwActive(p, now));
  if (!active) return pubs.length ? 'revoked' : 'final';
  const cta = vwNotices(state, [active.id])[0];
  if (cta?.action === 'approve') return 'approved';
  if (cta?.action === 'order') return 'ordered';
  return Object.values(state.events).some((log) => log.publicationId === active.id) ? 'viewed' : 'published';
}

export interface ProposalListItem {
  id: string;
  status: ProposalStatus;
  statusLabel: string;
  versionId: string;
  kind: 'draft' | 'final';
  number: string | null;
  title: string;
  recipient: string;
  templateId: string;
  templateName: string;
  items: number;
  itemsLabel: string; // «2 позиции»
  qty: number;
  qtyLabel: string; // «450 шт.»
  total: number; // рубли, для клиента покупателя
  totalLabel: string;
  markupPct: number; // внутреннее: сколько добавлено к ценам gifts.ru
  createdAt: string;
  updatedAt: string | null;
  updatedAtLabel: string;
  link: { id: string; token: string; expiresAt: string | null } | null; // активная ссылка (любой итоговой версии)
  views: number;
  lastViewedAt: string | null;
  lastViewedAtLabel: string; // пусто, если просмотров не было
  cta: number;
  unread: number;
}

const vwWhen = (iso: string | null | undefined): string => (iso ? formatDateTimeRu(iso) : '');

export function listFor(state: CabinetState, customerId: string, now: string): ProposalListItem[] {
  const rows = state.proposals
    .filter((p) => p.ownerId === customerId)
    .map((proposal): ProposalListItem | null => {
      const version = state.versions[proposal.currentVersionId];
      if (!version) return null;
      const pubs = state.publications.filter((p) => p.proposalId === proposal.id);
      const active = pubs.find((p) => vwActive(p, now)) ?? null;
      const ids = pubs.map((p) => p.id);
      const summary = summarizeEvents(vwSessions(state, ids));
      const notices = vwNotices(state, ids);
      const qty = version.snapshot.lines.reduce((n, l) => n + l.qty, 0);
      const items = version.snapshot.lines.length;
      const status = statusOf(state, proposal, now);
      return {
        id: proposal.id,
        status,
        statusLabel: STATUS_LABEL[status],
        versionId: version.id,
        kind: version.kind,
        number: version.number ?? null,
        title: version.settings.title,
        recipient: version.settings.recipientCompany,
        templateId: version.settings.templateId,
        templateName: TEMPLATES.find((t) => t.id === version.settings.templateId)?.name ?? version.settings.templateId,
        items,
        itemsLabel: pluralRu(items, 'позиция', 'позиции', 'позиций'),
        qty,
        qtyLabel: `${formatInt(qty)} шт.`,
        total: fromKop(version.snapshot.totals.totalKop),
        totalLabel: formatMoney(fromKop(version.snapshot.totals.totalKop)),
        markupPct: version.snapshot.markupPct,
        createdAt: proposal.createdAt,
        updatedAt: version.updatedAt ?? version.createdAt,
        updatedAtLabel: vwWhen(version.updatedAt ?? version.createdAt),
        link: active ? { id: active.id, token: active.token, expiresAt: active.expiresAt } : null,
        views: summary.views,
        lastViewedAt: summary.lastViewedAt,
        lastViewedAtLabel: vwWhen(summary.lastViewedAt),
        cta: notices.length,
        unread: notices.filter((n) => !n.read).length,
      };
    })
    .filter((r): r is ProposalListItem => r !== null);
  return rows.sort((a, b) => vwMs(b.updatedAt ?? b.createdAt) - vwMs(a.updatedAt ?? a.createdAt));
}

// Сколько предложений — словами: «1 предложение», «2 предложения», «5 предложений».
export const proposalsCountLabel = (count: number): string => `${formatInt(count)} ${pluralRu(count, 'предложение', 'предложения', 'предложений')}`;

// ---- уведомления кабинета: нажатия клиента по ссылкам моих КП ----

export interface NoticeView {
  id: string;
  proposalId: string;
  at: string;
  atLabel: string;
  action: 'approve' | 'order';
  actionLabel: string; // «Согласовано» / «Запрос заказа»
  comment: string;
  name: string;
  email: string;
  read: boolean;
  number: string | null; // номер КП (у черновика его нет)
  title: string;
}

export const CTA_LABEL: Record<'approve' | 'order', string> = { approve: 'Согласовано', order: 'Запрос заказа' };

export function noticeViews(state: CabinetState, customerId: string): NoticeView[] {
  return state.notices
    .filter((n) => {
      const proposal = state.proposals.find((p) => p.id === n.proposalId);
      return proposal?.ownerId === customerId;
    })
    .map((n) => {
      const version = state.versions[state.proposals.find((p) => p.id === n.proposalId)?.currentVersionId ?? ''];
      return {
        id: n.id,
        proposalId: n.proposalId,
        at: n.at,
        atLabel: formatDateTimeRu(n.at),
        action: n.action,
        actionLabel: CTA_LABEL[n.action],
        comment: n.comment,
        name: n.name,
        email: n.email,
        read: n.read,
        number: version?.number ?? null,
        title: version?.settings.title ?? '',
      };
    });
}

// ---- корзина → что попадёт в КП: строки с суммами по снимку, до создания черновика ----

export interface CartPreviewRow {
  position: number;
  name: string;
  qty: number;
  qtyLabel: string;
  imprintName: string | null;
  total: number;
  totalLabel: string;
}
export interface CartPreview {
  date: string;
  dateLabel: string;
  customerName: string;
  markupPct: number;
  note: string; // каким ценам верить: наценка профиля или цены gifts.ru
  rows: CartPreviewRow[];
  total: number;
  totalLabel: string;
}

// Снимок строится с наценкой профиля продавца по умолчанию — как она пойдёт в черновик;
// в конструкторе наценку можно изменить. Суммы здесь те же, что в строках снимка.
export function previewOf(snapshot: Snapshot): CartPreview {
  const rows = snapshot.lines.map((l) => ({
    position: l.position,
    name: l.name,
    qty: l.qty,
    qtyLabel: `${formatInt(l.qty)} ${l.unit}`,
    imprintName: l.imprint?.name ?? null,
    total: fromKop(l.totalKop),
    totalLabel: formatMoney(fromKop(l.totalKop)),
  }));
  const pct = snapshot.markupPct;
  return {
    date: snapshot.date,
    dateLabel: formatDateRu(snapshot.date),
    customerName: snapshot.customerName,
    markupPct: pct,
    note: pct
      ? `товары и нанесение по правилам движка, с наценкой профиля ${pct} % — как они пойдут в КП`
      : 'товары и нанесение по правилам движка, без наценки — как они пойдут в КП',
    rows,
    total: fromKop(snapshot.totals.totalKop),
    totalLabel: formatMoney(fromKop(snapshot.totals.totalKop)),
  };
}

// ---- история ----

export interface HistoryEntry {
  id: string;
  kind: 'draft' | 'final';
  number: string | null;
  createdAt: string;
  createdAtLabel: string;
  updatedAt: string | null;
  parentId: string | null;
  current: boolean;
  depth: number; // уровень в дереве версий
  changes: VersionChange[]; // отличия от родителя: у копии — что уже поменяли в черновике
}

export function historyOf(state: CabinetState, customerId: string, proposalId: string): HistoryEntry[] {
  const proposal = vwProposal(state, customerId, proposalId);
  const versions = Object.values(state.versions).filter((v) => v.proposalId === proposal.id);
  const flat: Array<{ node: LineageNode; depth: number }> = [];
  const walk = (nodes: LineageNode[], depth: number): void => {
    for (const node of nodes) {
      flat.push({ node, depth });
      walk(node.children, depth + 1);
    }
  };
  walk(lineageTree(versions), 0);
  return flat.map(({ node, depth }): HistoryEntry => {
    const v = node.version;
    const parent = v.parentId ? state.versions[v.parentId] : undefined;
    return {
      id: v.id,
      kind: v.kind,
      number: v.number ?? null,
      createdAt: v.createdAt,
      createdAtLabel: formatDateTimeRu(v.createdAt),
      updatedAt: v.updatedAt ?? null,
      parentId: v.parentId,
      current: v.id === proposal.currentVersionId,
      depth,
      changes: parent ? diffVersions(parent, v) : [],
    };
  });
}

// ---- аналитика ----

export interface SessionView {
  sessionId: string;
  viewer: string | null;
  startedAt: string;
  atLabel: string;
  seconds: number;
  maxItem: number | null;
  items: Array<{ item: number; seconds: number }>;
  downloads: string[];
  cta: Array<'approve' | 'order'>;
}

export interface AnalyticsView {
  views: number;
  uniqueViewers: number;
  uniqueViewersLabel: string; // «1 гость», «2 гостя»
  totalSeconds: number;
  totalSecondsLabel: string;
  maxItem: number | null;
  maxItemLabel: string; // «1 из 2» или «—»
  lastViewedAt: string | null;
  lastViewedAtLabel: string;
  positions: number;
  sessions: SessionView[]; // последние просмотры, не более 50
  items: Array<{ position: number; seconds: number; secondsLabel: string; viewers: number }>; // время по позициям за все просмотры
  cta: Array<{ id: string; at: string; atLabel: string; actionLabel: string; action: 'approve' | 'order'; comment: string; name: string; email: string; read: boolean }>;
  links: Array<{ id: string; status: 'active' | 'revoked' | 'expired'; createdAt: string; expiresAt: string | null; views: number }>;
}

const MAX_SESSION_ROWS = 50;

export function analyticsOf(state: CabinetState, customerId: string, proposalId: string, now: string): AnalyticsView {
  const proposal = vwProposal(state, customerId, proposalId);
  const pubs = state.publications.filter((p) => p.proposalId === proposal.id);
  const summary = summarizeEvents(vwSessions(state, pubs.map((p) => p.id)));
  const positions = Math.max(0, ...Object.values(state.versions).filter((v) => v.proposalId === proposal.id).map((v) => v.snapshot.lines.length));
  const perItem = new Map<number, { seconds: number; viewers: number }>();
  for (const s of summary.sessions) {
    for (const it of s.items) {
      const row = perItem.get(it.item) ?? { seconds: 0, viewers: 0 };
      perItem.set(it.item, { seconds: row.seconds + it.seconds, viewers: row.viewers + 1 });
    }
  }
  return {
    views: summary.views,
    uniqueViewers: summary.uniqueViewers,
    uniqueViewersLabel: pluralRu(summary.uniqueViewers, 'гость', 'гостя', 'гостей'),
    totalSeconds: summary.totalSeconds,
    totalSecondsLabel: formatDuration(summary.totalSeconds),
    maxItem: summary.maxItem,
    maxItemLabel: summary.maxItem && positions ? `${summary.maxItem} из ${positions}` : '—',
    lastViewedAt: summary.lastViewedAt,
    lastViewedAtLabel: vwWhen(summary.lastViewedAt),
    positions,
    sessions: summary.sessions.slice(0, MAX_SESSION_ROWS).map((s) => ({
      sessionId: s.sessionId,
      viewer: s.viewer,
      startedAt: s.startedAt,
      atLabel: formatDateTimeRu(s.startedAt),
      seconds: s.seconds,
      maxItem: s.maxItem,
      items: s.items,
      downloads: s.downloads,
      cta: s.cta.map((c) => c.action as 'approve' | 'order'),
    })),
    items: [...perItem.entries()]
      .map(([position, r]) => ({ position, seconds: r.seconds, secondsLabel: formatDuration(r.seconds), viewers: r.viewers }))
      .sort((a, b) => a.position - b.position),
    cta: vwNotices(state, pubs.map((p) => p.id)).map((n) => ({ id: n.id, at: n.at, atLabel: formatDateTimeRu(n.at), actionLabel: CTA_LABEL[n.action], action: n.action, comment: n.comment, name: n.name, email: n.email, read: n.read })),
    links: pubs.map((p) => ({
      id: p.id,
      status: p.status === 'revoked' ? 'revoked' : p.expiresAt && vwMs(p.expiresAt) <= vwMs(now) ? 'expired' : 'active',
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      views: summarizeEvents(vwSessions(state, [p.id])).views,
    })),
  };
}

// ---- конструктор ----

export interface EditorField {
  key: string;
  type: 'text' | 'rich' | 'image';
  label: string;
  value: string | RichDoc | null; // что стоит сейчас; null — из источника (для картинки value — ref выбранной)
  source: string | RichDoc | null; // источник, к которому вернёт «Сброс»
  overridden: boolean;
  images?: SnapshotImage[]; // для картинки: из чего выбирать
}

export interface EditorView {
  proposalId: string;
  status: ProposalStatus;
  statusLabel: string;
  versionId: string;
  kind: 'draft' | 'final';
  canEdit: boolean;
  number: string | null;
  createdAt: string;
  createdAtLabel: string; // «17.12.2026»
  updatedAt: string | null;
  updatedAtLabel: string; // «17.12.2026 22:43»
  templates: Array<Pick<Template, 'id' | 'name' | 'description' | 'layout' | 'withImages'>>;
  settings: ProposalSettings;
  seller: { kind: 'buyer' | 'gifts'; name: string; brand: string; defaultMarkupPct: number };
  prices: {
    date: string;
    dateLabel: string;
    validUntil: string | null;
    validUntilLabel: string;
    markupPct: number;
    baseTotal: number;
    baseTotalLabel: string;
    total: number;
    totalLabel: string;
    markupLabel: string; // сумма наценки в рублях или пусто
  }; // baseTotal — внутреннее
  doc: { html: string; css: string; layout: string; title: string; positions: number; fields: EditorField[] };
  publication: { id: string; token: string; accessMode: 'password' | 'email'; accessLabel: string; expiresAt: string | null; expiresLabel: string; versionId: string; current: boolean } | null;
  assets: { count: number; max: number };
}

export function editorView(state: CabinetState, customerId: string, proposalId: string, now: string): EditorView {
  const proposal = vwProposal(state, customerId, proposalId);
  const version = state.versions[proposal.currentVersionId];
  if (!version) throw new CabinetError('not_found', 'Версия КП не найдена');
  const { snapshot, overrides, settings } = version;
  const doc = resolveDocument(snapshot, overrides, settings.templateId, settings);

  // Что можно править: статические блоки шаблона и поля позиций. Блоки-настройки (заголовок,
  // получатель) меняются в панели настроек, а не в тексте.
  const fields: EditorField[] = [];
  for (const block of doc.blocks) {
    if (!block.editable || doc.template.blocks.find((b) => b.key === block.key)?.setting) continue;
    const field: EditorField = {
      key: block.key,
      type: block.type as 'text' | 'rich' | 'image',
      label: block.label,
      value: block.overridden ? block.value : null,
      source: block.source,
      overridden: block.overridden,
    };
    if (block.type === 'image') field.images = imagesForKey(block.key, snapshot);
    if (block.type === 'rich' && !field.source) field.source = plainToRich(snapshot.seller.contacts);
    fields.push(field);
  }
  for (const it of doc.items) {
    const line = snapshot.lines.find((l) => l.lineId === it.lineId);
    fields.push({ key: `item.${it.lineId}.name`, type: 'text', label: 'Наименование', value: it.nameOverridden ? it.name : null, source: line?.name ?? it.name, overridden: it.nameOverridden });
    fields.push({
      key: `item.${it.lineId}.description`,
      type: 'rich',
      label: 'Описание',
      value: it.descriptionOverridden ? (overrides[`item.${it.lineId}.description`] as RichDoc) : null,
      source: plainToRich(it.sourceDescription),
      overridden: it.descriptionOverridden,
    });
    if (templateHasField(doc.template, 'image')) {
      fields.push({
        key: `item.${it.lineId}.image`,
        type: 'image',
        label: 'Фотография',
        value: it.imageOverridden ? it.image.ref : null,
        source: line?.image.ref ?? null,
        overridden: it.imageOverridden,
        images: imagesForKey(`item.${it.lineId}.image`, snapshot),
      });
    }
  }

  const active = state.publications.find((p) => p.proposalId === proposal.id && vwActive(p, now)) ?? null;
  const status = statusOf(state, proposal, now);
  const markupPct = snapshot.markupPct;
  const baseTotal = fromKop(snapshot.totals.baseTotalKop);
  const total = fromKop(snapshot.totals.totalKop);
  return {
    proposalId: proposal.id,
    status,
    statusLabel: STATUS_LABEL[status],
    versionId: version.id,
    kind: version.kind,
    canEdit: version.kind === 'draft',
    number: version.number ?? null,
    createdAt: version.createdAt,
    createdAtLabel: formatDateRu(version.createdAt.slice(0, 10)),
    updatedAt: version.updatedAt ?? null,
    updatedAtLabel: vwWhen(version.updatedAt ?? version.createdAt),
    templates: TEMPLATES.map(({ id, name, description, layout, withImages }) => ({ id, name, description, layout, withImages })),
    settings,
    seller: { kind: snapshot.seller.kind, name: snapshot.seller.name, brand: snapshot.seller.brand, defaultMarkupPct: snapshot.seller.defaultMarkupPct },
    prices: {
      date: snapshot.date,
      dateLabel: formatDateRu(snapshot.date),
      validUntil: snapshot.validUntil,
      validUntilLabel: snapshot.validUntil ? formatDateRu(snapshot.validUntil) : '—',
      markupPct,
      baseTotal,
      baseTotalLabel: formatMoney(baseTotal),
      total,
      totalLabel: formatMoney(total),
      markupLabel: markupPct ? formatMoney(total - baseTotal) : '',
    },
    doc: { html: renderHtml(doc, 'edit'), css: KP_CSS, layout: doc.template.layout, title: doc.title, positions: doc.items.length, fields },
    publication: active
      ? {
          id: active.id,
          token: active.token,
          accessMode: active.access.mode,
          accessLabel: active.access.mode === 'password' ? 'Вход по паролю' : 'Вход по email из списка',
          expiresAt: active.expiresAt,
          expiresLabel: active.expiresAt ? `до ${formatDateRu(active.expiresAt.slice(0, 10))}` : 'без срока',
          versionId: active.versionId,
          current: active.versionId === version.id,
        }
      : null,
    assets: { count: snapshot.assets.length, max: MAX_ASSETS },
  };
}

// ---- файлы ----

const FILE_MIME: Record<DownloadFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export const DOWNLOAD_FORMATS: DownloadFormat[] = ['pdf', 'xlsx', 'docx'];

export function fileMime(format: DownloadFormat): string {
  return FILE_MIME[format];
}

export function fileName(version: ProposalVersion, format: DownloadFormat): string {
  const base = version.number ? version.number.replace('/', '-') : `КП-черновик-${version.proposalId.slice(1)}`;
  return `${base}.${format}`;
}

// Картинки для Word: PNG и JPEG берутся из снимка как есть, SVG (иллюстрации каталога)
// растеризует вызывающий — сервер читает готовые PNG, страница рисует SVG на canvas.
export type Rasterize = (image: SnapshotImage) => Promise<DocxImage | null> | DocxImage | null;

export async function docxImages(doc: ReturnType<typeof resolveDocument>, rasterize: Rasterize): Promise<Record<string, DocxImage>> {
  const refs = new Map<string, SnapshotImage>();
  for (const it of doc.items) refs.set(it.image.ref, it.image);
  if (doc.seller.logo) refs.set(doc.seller.logo.ref, doc.seller.logo);
  const images: Record<string, DocxImage> = {};
  for (const [ref, image] of refs) {
    if (image.mime === 'image/png' || image.mime === 'image/jpeg') {
      const parsed = dataUrlToBytes(image.dataUrl);
      if (parsed) images[ref] = { mime: image.mime, bytes: parsed.bytes };
    } else {
      const raster = await rasterize(image);
      if (raster) images[ref] = raster;
    }
  }
  return images;
}

// Excel и Word собирает ядро; PDF — печать того же HTML (printHtml), её делает вызывающий.
export async function buildFile(
  version: ProposalVersion,
  format: 'xlsx' | 'docx',
  rasterize: Rasterize,
): Promise<{ bytes: Uint8Array; mime: string; filename: string }> {
  const doc = resolveDocument(version.snapshot, version.overrides, version.settings.templateId, version.settings);
  if (format === 'xlsx') return { bytes: buildXlsx(doc), mime: fileMime('xlsx'), filename: fileName(version, 'xlsx') };
  return { bytes: buildDocx(doc, await docxImages(doc, rasterize)), mime: fileMime('docx'), filename: fileName(version, 'docx') };
}
