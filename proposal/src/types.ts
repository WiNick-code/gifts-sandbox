// Типы ядра конструктора КП. Только типы: в сборку для браузера файл не входит.
//
// Снимок (Snapshot) хранит всё, что нужно для документа, разделённое на две части:
//   — публичную (то, что уходит конечному клиенту покупателя);
//   — внутреннюю (цены движка для покупателя, себестоимость, условия договора):
//     она нужна продавцу и gifts.ru, но в документ и на публичную страницу не попадает
//     (publicView в snapshot.ts — явная проекция по белому списку).

export type ISODate = string;

export type ImageKind = 'png' | 'jpeg' | 'svg';
export type RenderMode = 'edit' | 'view';

// ---- ограниченный rich-text: абзацы, заголовки, списки, три выделения, ссылка ----

export type RichMark = 'b' | 'i' | 'u';

export interface RichText {
  type: 'text';
  text: string;
  marks?: RichMark[];
  href?: string; // только http(s) и mailto — остальное отбрасывается при нормализации
}

export interface RichPara {
  type: 'p';
  align?: 'left' | 'center' | 'right';
  content: RichText[];
}

export interface RichHeading {
  type: 'h2' | 'h3';
  content: RichText[];
}

export interface RichList {
  type: 'ul' | 'ol';
  items: RichText[][];
}

export type RichBlock = RichPara | RichHeading | RichList;

export interface RichDoc {
  type: 'doc';
  content: RichBlock[];
}

// ---- картинка: ссылка на неизменяемый объект ----
// ref: «catalog:<sku>:<n>» — картинка из карточки товара; «asset:<id>» — загрузка покупателя.
// Для итоговых КП в ref хранится содержимое (data:-URI), а не адрес: файл по адресу могут заменить.

export interface SnapshotImage {
  ref: string;
  source: 'catalog' | 'asset';
  mime: string; // image/svg+xml | image/png | image/jpeg
  dataUrl: string; // содержимое целиком — снимок самодостаточен
  alt?: string;
  sku?: string | null; // к какому артикулу относится загрузка; null — логотип продавца
}

// ---- нанесение строки: техника, цвета, деньги и срок на дату снимка ----

export interface SnapshotImprint {
  method: string;
  name: string;
  colors: number;
  basePricePerUnitKop: number; // цена калькулятора (внутреннее)
  baseSetupFeeKop: number;
  pricePerUnitKop: number; // с наценкой — то, что видит клиент покупателя
  setupFeeKop: number;
  productionDays: number;
}

export interface SnapshotLine {
  lineId: string;
  position: number; // номер в документе, с 1
  sku: string;
  productId: number | null;
  name: string;
  qty: number;
  unit: string;
  category: string;
  description: string; // исходный текст из карточки товара — к нему возвращается «Сброс»
  baseUnitKop: number; // цена за штуку для покупателя в gifts.ru: товар + нанесение (внутреннее)
  unitKop: number; // цена продавца в КП за штуку с нанесением: база × (1 + наценка) (публичное)
  totalKop: number; // unitKop × qty + приладка
  imprint: SnapshotImprint | null;
  images: SnapshotImage[]; // из чего можно выбрать: карточка товара + загрузки по артикулу
  image: SnapshotImage; // выбранная
  internal: LineInternal;
}

export interface LineInternal {
  listPriceKop: number;
  contractPriceKop: number;
  engineUnitKop: number;
  termId: string | null;
  termTitle: string;
  source: 'list' | 'contract' | 'promo';
  validTo?: ISODate;
  candidates: unknown[]; // объяснения движка — только для покупателя
  margin: number;
}

// ---- продавец: от чьего имени оформлено КП ----
// kind «buyer» — КП идёт от компании покупателя (агентство, реселлер): его цены с наценкой,
// его бренд и контакты; «gifts» — от gifts.ru с ценами покупателя без наценки (корпоративные клиенты).

export interface SellerProfile {
  kind: 'buyer' | 'gifts';
  name: string; // полное название
  brand: string; // как подписаться в документе
  contacts: string; // многострочный текст
  accent: string; // цвет акцента документа
  onAccent: string; // текст на акценте
  defaultMarkupPct: number;
  logo: SnapshotImage | null;
}

export interface SnapshotTotals {
  goodsKop: number; // Σ unitKop × qty
  setupFeeKop: number; // разовая приладка
  totalKop: number; // goodsKop + setupFeeKop
  baseTotalKop: number; // столько же стоит покупателя в gifts.ru (внутреннее)
}

export interface Snapshot {
  version: 1;
  date: ISODate; // дата формирования — «Цены действительны на дату формирования КП»
  customerId: string;
  customerName: string;
  segment: string;
  seller: SellerProfile;
  markupPct: number; // внутреннее: клиент покупателя наценки не видит
  lines: SnapshotLine[];
  assets: SnapshotImage[]; // загрузки покупателя: картинки по артикулам и логотипы
  totals: SnapshotTotals;
  validUntil: ISODate | null; // ближайший срок окончания применённой акции, иначе дата + validityDays
  termsApplied: Array<{ termId: string; title: string; source: string; validTo?: ISODate }>; // внутреннее
}

// ---- настройки предложения: не правки блоков, а параметры документа ----

export interface ProposalSettings {
  templateId: string;
  title: string; // «Коммерческое предложение»
  number: string; // присваивается при фиксации; у черновика пусто
  recipientCompany: string;
  recipientPerson: string;
  validityDays: number;
  markupPct: number | null; // null — наценка профиля продавца
}

// ---- правки: разреженная карта «ключ блока → значение»; нет ключа — берётся снимок ----

export type OverrideValue = RichDoc | string;
export type Overrides = Record<string, OverrideValue>;

// ---- шаблон: манифест блоков ----

export type BlockType = 'text' | 'rich' | 'image' | 'items' | 'totals' | 'disclaimer';

export interface BlockDef {
  key: string; // семантический ключ: «doc.title», «item.*.description»
  type: BlockType;
  label: string;
  editable: boolean;
  setting?: string; // блок меняется не правкой, а настройкой предложения (заголовок, получатель)
}

export type TemplateLayout = 'document' | 'catalog' | 'brief';

export interface Template {
  id: string;
  name: string;
  description: string;
  layout: TemplateLayout;
  withImages: boolean;
  blocks: BlockDef[];
}

// ---- разрешённый документ: снимок + правки + шаблон, без привязки к формату ----

export interface ResolvedItem {
  lineId: string;
  position: number;
  sku: string;
  name: string;
  nameOverridden: boolean;
  qty: number;
  unit: string;
  unitPrice: number; // рубли, за штуку с нанесением
  total: number;
  imprint: { name: string; colors: number; setupFee: number; productionDays: number } | null;
  image: SnapshotImage;
  imageOverridden: boolean;
  descriptionHtml: string;
  descriptionText: string;
  descriptionOverridden: boolean;
  sourceDescription: string; // исходный текст — для «Сброса»
}

export interface ResolvedBlock {
  key: string;
  type: BlockType;
  label: string;
  editable: boolean;
  value: OverrideValue | null; // для текстовых блоков
  html: string; // для rich — готовый HTML
  overridden: boolean;
  source: OverrideValue | null; // значение из снимка (к нему возвращается «Сброс»)
}

export interface ResolvedSeller {
  brand: string;
  brandOverridden: boolean;
  contactsHtml: string;
  contactsOverridden: boolean;
  logo: SnapshotImage | null;
  logoOverridden: boolean;
  accent: string;
  onAccent: string;
}

export interface ResolvedDocument {
  template: Template;
  title: string;
  number: string;
  date: ISODate;
  validUntil: ISODate | null;
  recipient: { company: string; person: string };
  seller: ResolvedSeller;
  items: ResolvedItem[];
  totals: { goods: number; setupFee: number; total: number };
  blocks: ResolvedBlock[];
  disclaimer: string;
  markupPct: number; // внутреннее: в публичный HTML и файлы не выводится
  productionDays: number; // самый длинный срок производства среди позиций
}

// ---- публичная проекция снимка: только то, что увидит клиент покупателя ----

export interface PublicLine {
  position: number;
  sku: string;
  name: string;
  qty: number;
  unit: string;
  unitPrice: number; // рубли, за штуку с нанесением
  total: number;
  imprint: { name: string; colors: number; setupFee: number } | null;
  image: SnapshotImage;
  description: string;
}

export interface PublicView {
  date: ISODate;
  validUntil: ISODate | null;
  seller: { brand: string; contacts: string; logo: SnapshotImage | null };
  lines: PublicLine[];
  totals: { goods: number; setupFee: number; total: number };
}

// ---- версии и линия развития ----

export type VersionKind = 'draft' | 'final';

export interface ProposalVersion {
  id: string;
  kind: VersionKind;
  parentId: string | null; // версия, с которой сделана копия
  proposalId: string;
  number: string | null; // у итога — номер КП
  createdAt: string; // ISO
  updatedAt?: string; // ISO; у черновика — последнее сохранение
  createdBy: string; // customerId
  snapshot: Snapshot;
  overrides: Overrides;
  settings: ProposalSettings;
  frozen?: boolean; // итог: снимок и правки не меняются
}

// ---- публикация: ссылка на итоговую версию ----

export type AccessMode = 'password' | 'email';

export interface PublicationAccess {
  mode: AccessMode;
  passwordHash: string | null; // scrypt на сервере; в статике — открытый пароль (демо)
  emails: string[];
}

export interface Publication {
  id: string;
  proposalId: string;
  versionId: string;
  token: string; // некорректно угадываемый идентификатор ссылки
  access: PublicationAccess;
  status: 'active' | 'revoked';
  expiresAt: string | null;
  createdAt: string;
}

// ---- аналитика просмотров ----

export type AnalyticsEvent =
  | { t: 'start'; at: string; viewer: string | null }
  | { t: 'hb'; at: string; item: number | null } // heartbeat: вкладка видима, выше всего — позиция item
  | { t: 'item'; at: string; item: number } // позиция показана не меньше секунды
  | { t: 'cta'; at: string; action: 'approve' | 'order'; comment: string; name: string; email: string; consent: boolean } // согласие на обработку данных — обязательное
  | { t: 'download'; at: string; format: string };

export interface SessionSummary {
  sessionId: string;
  viewer: string | null;
  startedAt: string;
  endedAt: string;
  seconds: number; // сколько смотрел (по heartbeat, с пределом на интервал)
  maxItem: number | null; // до какой позиции доскроллил
  items: Array<{ item: number; seconds: number }>;
  cta: Array<{ action: string; at: string; comment: string; name: string; email: string }>;
  downloads: string[];
}

export interface AnalyticsSummary {
  sessions: SessionSummary[]; // от поздних к ранним
  views: number; // число сессий
  uniqueViewers: number; // разных зрителей, если известны (email); иначе число сессий
  totalSeconds: number;
  maxItem: number | null; // самая дальняя позиция за всё время
  lastViewedAt: string | null;
  cta: Array<{ action: string; at: string; comment: string; name: string; email: string }>;
}
