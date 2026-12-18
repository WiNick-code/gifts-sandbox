// Кабинет КП — чистые функции над состоянием: черновик → правки → итог → копия → публикация →
// события → аналитика. Сервер хранит состояние в файле и зовёт эти функции из роутов; статическая
// страница хранит то же состояние в localStorage и зовёт их же — переходы и проверки одни.
//
// Часы, генератор токенов и хеш пароля приходят аргументами: модулю не нужны ни таймер, ни хранилище.
// Любой отказ — CabinetError с кодом: сервер превращает код в статус HTTP (400 / 403 / 404 / 409),
// страница — в сообщение у поля.

import type { AccessMode, AnalyticsEvent, ProposalSettings, ProposalVersion, Publication, Snapshot, SnapshotImage } from './types.ts';
import type { SnapshotInput } from './snapshot.ts';
import { MIME_OF, dataUrlToBytes, imageKind, imageSize } from './image.ts';
import { clampMarkup } from './seller.ts';
import { TEMPLATES } from './templates.ts';
import { applyOverrides } from './overrides.ts';
import { DEFAULT_VALIDITY_DAYS, MAX_VALIDITY_DAYS, makeSnapshot, reprice, validityHorizon } from './snapshot.ts';
import { resolveDocument } from './resolve.ts';
import { renderHtml } from './html.ts';
import { copyVersion, newVersion } from './lineage.ts';
import { formatDateRu } from './date.ts';
import { pluralRu } from './text.ts';

export type CabinetCode = 'invalid' | 'forbidden' | 'not_found' | 'conflict';
export type ProposalStatus = 'draft' | 'final' | 'published' | 'viewed' | 'approved' | 'ordered' | 'revoked';
export type DownloadFormat = 'pdf' | 'xlsx' | 'docx';
export type PublicationState = 'active' | 'revoked' | 'expired' | 'missing';

export class CabinetError extends Error {
  code: CabinetCode;
  constructor(code: CabinetCode, message: string) {
    super(message);
    this.name = 'CabinetError';
    this.code = code;
  }
}

export const CABINET_KEY = 'gifts.proposals.v1'; // ключ состояния в localStorage статической страницы
export const MAX_ATTEMPTS = 5; // неверных попыток входа…
export const ATTEMPT_WINDOW_MS = 10 * 60 * 1000; // …за 10 минут — дальше ссылка закрывается на оставшееся время
export const ACCESS_TTL_MS = 12 * 3600 * 1000; // открытый доступ живёт 12 часов
export const MAX_ASSETS = 12; // загрузок на один черновик
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_IMAGE_SIDE = 4000;
export const MAX_EXPIRY_DAYS = 90;
export const MAX_EMAILS = 20;
export const MAX_EVENTS_PER_REQUEST = 200;
export const MAX_EVENTS_PER_SESSION = 5000;
const CABINET_DOWNLOAD_FORMATS: DownloadFormat[] = ['pdf', 'xlsx', 'docx'];
const CAB_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,189}\.[^\s@]{2,}$/;
const CAB_SESSION_ID = /^[A-Za-z0-9_-]{6,64}$/;
const TITLE_MAX = 500;
const RECIPIENT_MAX = 200;
const DAY_MS = 24 * 3600 * 1000;

export interface ProposalRecord {
  id: string;
  ownerId: string; // customerId
  createdAt: string;
  currentVersionId: string; // актуальная версия: черновик или итог
}

export interface PublicationRecord extends Publication {
  failedAttempts: string[]; // моменты неверных попыток входа (ISO)
  revokedAt?: string;
}

// Открытый доступ после гейта. На сервере его идентификатор уезжает в HttpOnly cookie,
// в статике — в sessionStorage: перезагрузка вкладки не спрашивает пароль заново.
export interface AccessSession {
  id: string;
  publicationId: string;
  viewer: string | null; // email, если входили по почте
  createdAt: string;
  expiresAt: string;
}

export interface Notice {
  id: string;
  proposalId: string;
  publicationId: string;
  at: string;
  action: 'approve' | 'order';
  comment: string;
  name: string;
  email: string;
  read: boolean;
}

export interface CabinetState {
  version: 1;
  seq: number; // общий счётчик идентификаторов
  numberSeq: number; // счётчик номеров итоговых КП
  proposals: ProposalRecord[];
  versions: Record<string, ProposalVersion>;
  publications: PublicationRecord[];
  sessions: Record<string, AccessSession>; // по accessId
  events: Record<string, { publicationId: string; events: AnalyticsEvent[] }>; // по sessionId просмотра
  notices: Notice[]; // уведомления покупателя о кнопках клиента
}

export function emptyCabinet(): CabinetState {
  return { version: 1, seq: 0, numberSeq: 0, proposals: [], versions: {}, publications: [], sessions: {}, events: {}, notices: [] };
}

const cabIsObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const cabTime = (v: unknown): number => {
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? 0 : t;
};
const cabText = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const cabInvalid = (message: string): CabinetError => new CabinetError('invalid', message);

// Восстановить состояние из сохранённого (файл сервера, localStorage). Состояние чужой версии
// или без обязательных коллекций не годится: пустой кабинет лучше, чем половина данных.
export function loadCabinet(raw: unknown): CabinetState | null {
  if (!cabIsObj(raw) || raw.version !== 1) return null;
  if (!Array.isArray(raw.proposals) || !Array.isArray(raw.publications) || !Array.isArray(raw.notices)) return null;
  if (!cabIsObj(raw.versions) || !cabIsObj(raw.sessions) || !cabIsObj(raw.events)) return null;
  if (!Number.isInteger(raw.seq) || !Number.isInteger(raw.numberSeq)) return null;
  const state = raw as unknown as CabinetState;
  return {
    ...state,
    publications: state.publications.map((p) => ({ ...p, failedAttempts: Array.isArray(p.failedAttempts) ? p.failedAttempts : [] })),
  };
}

// Идентификатор ссылки: 128 случайных бит из Web Crypto (есть и в Node 22, и в браузере).
// Запасного генератора нет: предсказуемый идентификатор ссылки хуже, чем отказ.
export function randomToken(): string {
  const bytes = new Uint8Array(16);
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!webCrypto?.getRandomValues) throw new Error('Web Crypto недоступен: ссылку без него не выпустить');
  webCrypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- поиск и проверки доступа покупателя ----

function cabProposal(state: CabinetState, customerId: string, proposalId: unknown): ProposalRecord {
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) throw new CabinetError('not_found', 'КП не найдено');
  if (!customerId || proposal.ownerId !== customerId) throw new CabinetError('forbidden', 'Это КП принадлежит другому покупателю');
  return proposal;
}

function cabVersion(state: CabinetState, proposalId: string, versionId: string): ProposalVersion {
  const version = state.versions[versionId];
  if (!version || version.proposalId !== proposalId) throw new CabinetError('not_found', 'Версия КП не найдена');
  return version;
}

// Черновик, который можно править: текущая версия предложения.
function cabDraft(state: CabinetState, customerId: string, proposalId: unknown): { proposal: ProposalRecord; version: ProposalVersion } {
  const proposal = cabProposal(state, customerId, proposalId);
  const version = cabVersion(state, proposal.id, proposal.currentVersionId);
  if (version.kind !== 'draft') throw new CabinetError('conflict', 'Итоговое КП не меняется — скопируйте его в черновик');
  return { proposal, version };
}

function cabPut(state: CabinetState, version: ProposalVersion): CabinetState {
  return {
    ...state,
    versions: { ...state.versions, [version.id]: version },
    proposals: state.proposals.map((p) => (p.id === version.proposalId ? { ...p, currentVersionId: version.id } : p)),
  };
}

// ---- создание и правки ----

export function defaultSettings(snapshot: Snapshot, validityDays: number): ProposalSettings {
  return {
    templateId: 'document',
    title: 'Коммерческое предложение',
    number: '',
    recipientCompany: '',
    recipientPerson: '',
    validityDays: Math.max(1, Math.min(MAX_VALIDITY_DAYS, Math.round(validityDays) || DEFAULT_VALIDITY_DAYS)),
    markupPct: snapshot.markupPct,
  };
}

export function createDraft(state: CabinetState, input: SnapshotInput, now: string): { state: CabinetState; proposal: ProposalRecord; version: ProposalVersion } {
  const customerId = cabText(input.customer?.id);
  if (!customerId) throw cabInvalid('Не указан покупатель');
  let snapshot: Snapshot;
  try {
    snapshot = makeSnapshot(input);
  } catch (e) {
    throw cabInvalid((e as Error).message);
  }
  const next = { ...state, seq: state.seq + 2 };
  const proposal: ProposalRecord = { id: `p${state.seq + 1}`, ownerId: customerId, createdAt: now, currentVersionId: `v${next.seq}` };
  const version = newVersion({
    id: proposal.currentVersionId,
    kind: 'draft',
    parentId: null,
    proposalId: proposal.id,
    number: null,
    createdAt: now,
    updatedAt: now,
    createdBy: customerId,
    snapshot,
    overrides: {},
    settings: defaultSettings(snapshot, input.validityDays),
  });
  return { state: { ...next, proposals: [proposal, ...state.proposals], versions: { ...state.versions, [version.id]: version } }, proposal, version };
}

// Автосохранение правок: всё или ничего — ошибочный ключ не даёт сохранить остальные.
export function saveOverrides(state: CabinetState, customerId: string, proposalId: string, patch: unknown, now: string): { state: CabinetState; version: ProposalVersion } {
  const { proposal, version: current } = cabDraft(state, customerId, proposalId);
  const { value, errors } = applyOverrides(current.overrides, patch, current.snapshot);
  if (errors.length) throw cabInvalid(errors.join('; '));
  const version = newVersion({ ...current, overrides: value, updatedAt: now });
  return { state: cabPut(state, version), version };
}

export function saveSettings(
  state: CabinetState,
  customerId: string,
  proposalId: string,
  patch: Record<string, unknown>,
  now: string,
): { state: CabinetState; version: ProposalVersion } {
  const { proposal, version: current } = cabDraft(state, customerId, proposalId);
  const snapshot = current.snapshot;
  const templateId = patch.templateId === undefined ? current.settings.templateId : cabText(patch.templateId);
  if (!TEMPLATES.some((t) => t.id === templateId)) throw cabInvalid('Неизвестный шаблон');

  const title = patch.title === undefined ? current.settings.title : cabText(patch.title);
  if (title.length > TITLE_MAX) throw cabInvalid(`Заголовок — до ${TITLE_MAX} символов`);
  const recipientCompany = patch.recipientCompany === undefined ? current.settings.recipientCompany : cabText(patch.recipientCompany);
  const recipientPerson = patch.recipientPerson === undefined ? current.settings.recipientPerson : cabText(patch.recipientPerson);
  if (recipientCompany.length > RECIPIENT_MAX || recipientPerson.length > RECIPIENT_MAX) throw cabInvalid(`Получатель — до ${RECIPIENT_MAX} символов`);

  const days = patch.validityDays === undefined ? current.settings.validityDays : patch.validityDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_VALIDITY_DAYS) {
    throw cabInvalid(`Срок действия — целое число от 1 до ${MAX_VALIDITY_DAYS} дней`);
  }

  // Наценка: null — как у профиля продавца; корпоративному клиенту prices gifts.ru без наценки.
  let markupPct = current.settings.markupPct ?? snapshot.markupPct;
  if (snapshot.seller.kind === 'gifts') markupPct = 0;
  else if (patch.markupPct === null) markupPct = snapshot.seller.defaultMarkupPct;
  else if (patch.markupPct !== undefined) {
    if (typeof patch.markupPct !== 'number' || !Number.isFinite(patch.markupPct) || patch.markupPct < 0 || patch.markupPct > 1000) {
      throw cabInvalid('Наценка — число от 0 до 1000 %');
    }
    markupPct = clampMarkup(patch.markupPct, snapshot.markupPct);
  }

  const repriced = reprice(snapshot, markupPct);
  const nextSnapshot = { ...repriced, validUntil: validityHorizon(repriced, days) };
  const settings: ProposalSettings = { ...current.settings, templateId, title, recipientCompany, recipientPerson, validityDays: days, markupPct };
  const changed = JSON.stringify(settings) !== JSON.stringify(current.settings) || nextSnapshot.validUntil !== snapshot.validUntil;
  const version = newVersion({ ...current, snapshot: nextSnapshot, settings, updatedAt: changed ? now : current.updatedAt });
  return { state: cabPut(state, version), version };
}

// Загруженная картинка: формат — по байтам, не по расширению и не по заявленному типу.
export function checkUpload(dataUrl: unknown): { mime: 'image/png' | 'image/jpeg'; width: number; height: number } {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil((MAX_IMAGE_BYTES / 3) * 4) + 40) {
    throw cabInvalid(`Картинка — до ${MAX_IMAGE_BYTES / 1024 / 1024} МБ`);
  }
  const parsed = dataUrlToBytes(dataUrl);
  if (!parsed) throw cabInvalid('Картинка не разобралась: нужен data:-URI в base64');
  const kind = imageKind(parsed.bytes);
  if (kind !== 'png' && kind !== 'jpeg') throw cabInvalid('Подходят только PNG и JPEG');
  const size = imageSize(parsed.bytes, kind);
  if (!size || size.width < 16 || size.height < 16 || size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) {
    throw cabInvalid(`Размер картинки — от 16 до ${MAX_IMAGE_SIDE} px по стороне`);
  }
  return { mime: MIME_OF[kind] as 'image/png' | 'image/jpeg', width: size.width, height: size.height };
}

// Добавить загрузку в черновик: картинку по артикулу (выбирается для позиции) или логотип продавца.
export function addAsset(
  state: CabinetState,
  customerId: string,
  proposalId: string,
  upload: { dataUrl?: unknown; sku?: unknown; alt?: unknown },
  now: string,
): { state: CabinetState; version: ProposalVersion; image: SnapshotImage } {
  const { version: current } = cabDraft(state, customerId, proposalId);
  if (current.snapshot.assets.length >= MAX_ASSETS) throw new CabinetError('conflict', `Загружено максимум картинок (${MAX_ASSETS})`);
  const checked = checkUpload(upload.dataUrl);
  const sku = upload.sku == null ? null : cabText(upload.sku);
  if (sku !== null && !current.snapshot.lines.some((l) => l.sku === sku)) throw cabInvalid('В КП нет товара с таким артикулом');
  const next = { ...state, seq: state.seq + 1 };
  const image: SnapshotImage = {
    ref: `asset:a${next.seq}`,
    source: 'asset',
    mime: checked.mime,
    dataUrl: upload.dataUrl as string,
    alt: cabText(upload.alt).slice(0, RECIPIENT_MAX) || undefined,
    sku,
  };
  const snapshot: Snapshot = {
    ...current.snapshot,
    assets: [...current.snapshot.assets, image],
    lines: sku === null ? current.snapshot.lines : current.snapshot.lines.map((l) => (l.sku === sku ? { ...l, images: [...l.images, image] } : l)),
  };
  const version = newVersion({ ...current, snapshot, updatedAt: now });
  return { state: cabPut(next, version), version, image };
}

// ---- итог, копия ----

export function finalize(state: CabinetState, customerId: string, proposalId: string, now: string): { state: CabinetState; version: ProposalVersion } {
  const { proposal, version: current } = cabDraft(state, customerId, proposalId);
  const next = { ...state, seq: state.seq + 1, numberSeq: state.numberSeq + 1 };
  const number = `КП-${String(now).slice(0, 4)}/${1000 + next.numberSeq}`;
  const version = newVersion({
    ...current,
    id: `v${next.seq}`,
    kind: 'final',
    parentId: current.id,
    proposalId: proposal.id,
    number,
    createdAt: now,
    updatedAt: now,
    settings: { ...current.settings, number },
    frozen: true,
  });
  return { state: cabPut(next, version), version };
}

// Копия итогового — новый черновик того же предложения со снимком и правками родителя.
export function copyToDraft(state: CabinetState, customerId: string, proposalId: string, versionId: string | null, now: string): { state: CabinetState; version: ProposalVersion } {
  const proposal = cabProposal(state, customerId, proposalId);
  const current = cabVersion(state, proposal.id, proposal.currentVersionId);
  const source = versionId ? cabVersion(state, proposal.id, versionId) : current;
  if (source.kind !== 'final') throw new CabinetError('conflict', 'В черновик копируется только итоговое КП');
  const next = { ...state, seq: state.seq + 1 };
  const version = newVersion({ ...copyVersion(source, `v${next.seq}`, now, customerId), updatedAt: now });
  return { state: cabPut(next, version), version };
}

// ---- публикация ----

export function publish(
  state: CabinetState,
  customerId: string,
  proposalId: string,
  access: { mode?: unknown; password?: unknown; emails?: unknown; expiresDays?: unknown },
  deps: { hash: (password: string) => string; token: () => string; now: string },
): { state: CabinetState; publication: PublicationRecord } {
  const proposal = cabProposal(state, customerId, proposalId);
  const current = cabVersion(state, proposal.id, proposal.currentVersionId);
  if (current.kind !== 'final' || !current.number) throw new CabinetError('conflict', 'Сначала зафиксируйте КП: публиковать можно только итог');

  const mode: AccessMode | null = access.mode === 'password' ? 'password' : access.mode === 'email' ? 'email' : null;
  if (!mode) throw cabInvalid('Доступ к ссылке — по паролю или по email');
  let passwordHash: string | null = null;
  let emails: string[] = [];
  if (mode === 'password') {
    const password = typeof access.password === 'string' ? access.password.trim() : '';
    if (password.length < 4 || password.length > 200) throw cabInvalid('Пароль — от 4 до 200 символов');
    passwordHash = deps.hash(password);
  } else {
    const list = Array.isArray(access.emails) ? access.emails : typeof access.emails === 'string' ? access.emails.split(/[,;\n]+/) : [];
    emails = [...new Set(list.map((e) => cabText(e).toLowerCase()).filter(Boolean))];
    if (!emails.length || emails.length > MAX_EMAILS) throw cabInvalid(`Укажите от 1 до ${MAX_EMAILS} адресов email`);
    const bad = emails.filter((e) => !CAB_EMAIL.test(e));
    if (bad.length) throw cabInvalid(`Проверьте адреса: ${bad.slice(0, 3).join(', ')}`);
  }
  const rawDays = access.expiresDays;
  if (rawDays != null && rawDays !== '' && !(typeof rawDays === 'number' && Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= MAX_EXPIRY_DAYS)) {
    throw cabInvalid(`Срок ссылки — целое число от 1 до ${MAX_EXPIRY_DAYS} дней или без ограничения`);
  }
  const days = typeof rawDays === 'number' ? rawDays : 0;

  const next = { ...state, seq: state.seq + 1 };
  const publication: PublicationRecord = {
    id: `b${next.seq}`,
    proposalId: proposal.id,
    versionId: current.id,
    token: deps.token(),
    access: { mode, passwordHash, emails },
    status: 'active',
    expiresAt: days ? new Date(cabTime(deps.now) + days * DAY_MS).toISOString() : null,
    createdAt: deps.now,
    failedAttempts: [],
  };
  // У клиента одна актуальная ссылка: прежние ссылки этого КП закрываются.
  const publications = state.publications.map((p) => (p.proposalId === proposal.id && p.status === 'active' ? { ...p, status: 'revoked' as const, revokedAt: deps.now } : p));
  return { state: { ...next, publications: [...publications, publication] }, publication };
}

export function revoke(state: CabinetState, customerId: string, publicationId: unknown, now: string): CabinetState {
  const publication = state.publications.find((p) => p.id === publicationId);
  if (!publication) throw new CabinetError('not_found', 'Ссылка не найдена');
  cabProposal(state, customerId, publication.proposalId);
  if (publication.status !== 'active') throw new CabinetError('conflict', 'Ссылка уже отозвана');
  return { ...state, publications: state.publications.map((p) => (p.id === publication.id ? { ...p, status: 'revoked', revokedAt: now } : p)) };
}

// ---- публичная часть: обложка, гейт, документ, события ----

const cabPublication = (state: CabinetState, token: unknown, now: string): { publication: PublicationRecord | null; status: PublicationState } => {
  if (typeof token !== 'string' || token.length > 64) return { publication: null, status: 'missing' };
  const publication = state.publications.find((p) => p.token === token);
  if (!publication) return { publication: null, status: 'missing' };
  if (publication.status !== 'active') return { publication, status: 'revoked' };
  if (publication.expiresAt && cabTime(publication.expiresAt) <= cabTime(now)) return { publication, status: 'expired' };
  return { publication, status: 'active' };
};

// Обложка ссылки — без цен: понять, что попал по адресу, и выбрать способ входа.
// Подписи (…Label) страница печатает как есть — форматирование дат и согласование здесь.
export interface Cover {
  status: PublicationState;
  accessMode?: AccessMode;
  title?: string;
  brand?: string;
  number?: string | null;
  date?: string;
  dateLabel?: string;
  expiresAt?: string | null;
  expiresLabel?: string; // «до 31.12.2026» или пусто — без срока
  positions?: number;
  positionsLabel?: string; // «2 позиции»
}

const cabDay = (iso: string | null | undefined): string => (iso ? formatDateRu(iso.slice(0, 10)) : '');

export function cover(state: CabinetState, token: unknown, now: string): Cover {
  const { publication, status } = cabPublication(state, token, now);
  if (!publication) return { status };
  const version = state.versions[publication.versionId];
  if (!version) return { status: 'missing' };
  const doc = resolveDocument(version.snapshot, version.overrides, version.settings.templateId, version.settings);
  return {
    status,
    accessMode: publication.access.mode,
    title: doc.title,
    brand: doc.seller.brand,
    number: version.number,
    date: doc.date,
    dateLabel: cabDay(doc.date),
    expiresAt: publication.expiresAt,
    expiresLabel: publication.expiresAt ? `до ${cabDay(publication.expiresAt)}` : '',
    positions: doc.items.length,
    positionsLabel: pluralRu(doc.items.length, 'позиция', 'позиции', 'позиций'),
  };
}

export type UnlockResult =
  | { status: 'ok'; accessId: string; viewer: string | null }
  | { status: 'wrong'; attemptsLeft: number }
  | { status: 'locked'; retryAfterSec: number; retryAfterMin: number }
  | { status: 'revoked' | 'expired' | 'missing' };

// Гейт: пароль (сверяется с хешем через deps.verify) или email из списка. Неверные попытки
// считаются для обоих способов — перебор адресов закрыт так же, как перебор пароля.
export function unlock(
  state: CabinetState,
  input: { token?: unknown; password?: unknown; email?: unknown; consent?: unknown },
  deps: { verify: (hash: string, password: string) => boolean; accessId: () => string; now: string; ttlMs?: number },
): { state: CabinetState; result: UnlockResult } {
  const { publication, status } = cabPublication(state, input.token, deps.now);
  // Отозванная и просроченная ссылки не отличаются от отсутствующей ничем, кроме сообщения.
  if (status !== 'active' || !publication) {
    const closed: 'revoked' | 'expired' | 'missing' = publication && status !== 'active' ? status : 'missing';
    return { state, result: { status: closed } };
  }
  const t = cabTime(deps.now);
  const recent = publication.failedAttempts.filter((at) => t - cabTime(at) < ATTEMPT_WINDOW_MS);
  if (recent.length >= MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((ATTEMPT_WINDOW_MS - (t - cabTime(recent[0]))) / 1000));
    return { state, result: { status: 'locked', retryAfterSec, retryAfterMin: Math.max(1, Math.ceil(retryAfterSec / 60)) } };
  }
  if (publication.access.mode === 'email' && input.consent !== true) throw cabInvalid('Нужно согласие на обработку персональных данных');

  let viewer: string | null = null;
  let ok = false;
  if (publication.access.mode === 'password') {
    ok = publication.access.passwordHash != null && typeof input.password === 'string' && deps.verify(publication.access.passwordHash, input.password);
  } else {
    const email = cabText(input.email).toLowerCase();
    ok = email !== '' && publication.access.emails.includes(email);
    viewer = ok ? email : null;
  }
  if (!ok) {
    const failed = { ...publication, failedAttempts: [...recent, deps.now] };
    return {
      state: { ...state, publications: state.publications.map((p) => (p.id === publication.id ? failed : p)) },
      result: { status: 'wrong', attemptsLeft: MAX_ATTEMPTS - recent.length - 1 },
    };
  }
  const accessId = deps.accessId();
  const alive = Object.fromEntries(Object.entries(state.sessions).filter(([, s]) => cabTime(s.expiresAt) > t));
  const session: AccessSession = {
    id: accessId,
    publicationId: publication.id,
    viewer,
    createdAt: deps.now,
    expiresAt: new Date(t + (deps.ttlMs ?? ACCESS_TTL_MS)).toISOString(),
  };
  return { state: { ...state, sessions: { ...alive, [accessId]: session } }, result: { status: 'ok', accessId, viewer } };
}

// Проверить открытый доступ: ссылка активна, сессия открыта для этой ссылки и не истекла.
function cabAccess(state: CabinetState, token: unknown, accessId: unknown, now: string): { publication: PublicationRecord; session: AccessSession } {
  const { publication, status } = cabPublication(state, token, now);
  // Закрытая ссылка отвечает так же, как несуществующая: документ по ней недоступен в любом случае.
  if (!publication || status !== 'active') throw new CabinetError('not_found', status === 'revoked' ? 'Ссылка отозвана' : status === 'expired' ? 'Ссылка истекла' : 'Ссылка не найдена');
  const session = typeof accessId === 'string' ? state.sessions[accessId] : undefined;
  if (!session || session.publicationId !== publication.id || cabTime(session.expiresAt) <= cabTime(now)) {
    throw new CabinetError('forbidden', 'Доступ не открыт: введите пароль или email');
  }
  return { publication, session };
}

export function publicDocument(
  state: CabinetState,
  token: unknown,
  accessId: unknown,
  now: string,
): { html: string; title: string; number: string | null; date: string; dateLabel: string; layout: string; positions: number; accessMode: AccessMode; viewer: string | null; expiresAt: string | null; expiresLabel: string } {
  const { publication, session } = cabAccess(state, token, accessId, now);
  const version = state.versions[publication.versionId];
  if (!version) throw new CabinetError('not_found', 'Версия КП не найдена');
  const doc = resolveDocument(version.snapshot, version.overrides, version.settings.templateId, version.settings);
  return {
    html: renderHtml(doc, 'view'),
    title: doc.title,
    number: version.number,
    date: doc.date,
    dateLabel: cabDay(doc.date),
    layout: doc.template.layout,
    positions: doc.items.length,
    accessMode: publication.access.mode,
    viewer: session.viewer,
    expiresAt: publication.expiresAt,
    expiresLabel: publication.expiresAt ? `до ${cabDay(publication.expiresAt)}` : '',
  };
}

// Версия для скачивания (PDF, Excel, Word) — только через открытый доступ.
export function publicVersion(state: CabinetState, token: unknown, accessId: unknown, now: string): ProposalVersion {
  const { publication } = cabAccess(state, token, accessId, now);
  const version = state.versions[publication.versionId];
  if (!version) throw new CabinetError('not_found', 'Версия КП не найдена');
  return version;
}

function cabEvent(raw: unknown, now: string, positions: number, viewer: string | null): AnalyticsEvent | null {
  if (!cabIsObj(raw)) return null;
  const at = cabTime(raw.at) ? new Date(cabTime(raw.at)).toISOString() : now;
  const item = typeof raw.item === 'number' && raw.item >= 1 && raw.item <= positions ? Math.round(raw.item) : null;
  switch (raw.t) {
    case 'start':
      return { t: 'start', at, viewer }; // кто смотрит — знает сессия доступа, а не клиент
    case 'hb':
      return { t: 'hb', at, item };
    case 'item':
      return item === null ? null : { t: 'item', at, item };
    case 'download':
      return typeof raw.format === 'string' && (CABINET_DOWNLOAD_FORMATS as string[]).includes(raw.format) ? { t: 'download', at, format: raw.format } : null;
    case 'cta': {
      const action = raw.action === 'approve' || raw.action === 'order' ? raw.action : null;
      const email = cabText(raw.email).toLowerCase();
      const name = cabText(raw.name);
      if (!action || raw.consent !== true) throw cabInvalid('Для кнопки нужно согласие на обработку персональных данных');
      if (!CAB_EMAIL.test(email)) throw cabInvalid('Укажите корректный email');
      if (!name || name.length > RECIPIENT_MAX) throw cabInvalid(`Укажите имя — до ${RECIPIENT_MAX} символов`);
      return { t: 'cta', at, action, comment: cabText(raw.comment).slice(0, 1000), name, email, consent: true };
    }
    default:
      return null;
  }
}

// События публичной страницы пачкой. Кнопка «Согласовать» / «Заказать» — одна на сеанс просмотра:
// вторая в том же сеансе не считается и уведомления не порождает.
export function recordEvents(
  state: CabinetState,
  input: { token?: unknown; accessId?: unknown; sessionId?: unknown; events?: unknown },
  now: string,
): CabinetState {
  const { publication, session } = cabAccess(state, input.token, input.accessId, now);
  const sessionId = cabText(input.sessionId);
  if (!CAB_SESSION_ID.test(sessionId)) throw cabInvalid('Некорректный идентификатор сеанса');
  const events = Array.isArray(input.events) ? input.events : [];
  if (!events.length || events.length > MAX_EVENTS_PER_REQUEST) throw cabInvalid(`Событий в запросе — от 1 до ${MAX_EVENTS_PER_REQUEST}`);
  const version = state.versions[publication.versionId];
  const positions = version?.snapshot.lines.length ?? 0;
  const parsed = events.map((e) => cabEvent(e, now, positions, session.viewer)).filter((e): e is AnalyticsEvent => e !== null);
  const log = state.events[sessionId];
  if (log && log.publicationId !== publication.id) throw cabInvalid('Сеанс уже привязан к другой ссылке');
  const existing = log?.events ?? [];
  const hasCta = existing.some((e) => e.t === 'cta');
  const fresh = parsed.filter((e) => e.t !== 'cta' || !hasCta).slice(0, Math.max(0, MAX_EVENTS_PER_SESSION - existing.length));
  if (!fresh.length) return state;
  const ctaNotices = fresh
    .filter((e) => e.t === 'cta')
    .map((e): Notice => {
      const c = e as Extract<AnalyticsEvent, { t: 'cta' }>;
      return { id: `n-${sessionId}`, proposalId: publication.proposalId, publicationId: publication.id, at: c.at, action: c.action, comment: c.comment, name: c.name, email: c.email, read: false };
    });
  return {
    ...state,
    events: { ...state.events, [sessionId]: { publicationId: publication.id, events: [...existing, ...fresh] } },
    notices: [...ctaNotices.reverse(), ...state.notices],
  };
}

// ---- уведомления покупателя ----

export function noticesFor(state: CabinetState, customerId: string): Notice[] {
  const own = new Set(state.proposals.filter((p) => p.ownerId === customerId).map((p) => p.id));
  return state.notices.filter((n) => own.has(n.proposalId));
}

export function markNoticesRead(state: CabinetState, customerId: string, ids: unknown): CabinetState {
  const own = new Set(noticesFor(state, customerId).map((n) => n.id));
  const target = ids === 'all' ? own : new Set(Array.isArray(ids) ? ids.filter((id) => own.has(id as string)) : []);
  return { ...state, notices: state.notices.map((n) => (target.has(n.id) && !n.read ? { ...n, read: true } : n)) };
}
