// Точка входа ядра для Node (бэкенд, тесты): всё ядро — одним импортом. В сборку для браузера
// файл не входит: сборка разворачивает модули по одному (scripts/build-web.ts, bundleProposal).
export type * from './types.ts';
export type {
  AccessSession,
  CabinetCode,
  CabinetState,
  Cover,
  DownloadFormat,
  Notice,
  ProposalRecord,
  ProposalStatus,
  PublicationRecord,
  PublicationState,
  UnlockResult,
} from './cabinet.ts';
export type { AnalyticsView, CartPreview, CartPreviewRow, EditorField, EditorView, HistoryEntry, NoticeView, ProposalListItem, Rasterize, SessionView } from './views.ts';
export { addDays, isIsoDate, formatDateRu, formatDateTimeRu } from './date.ts';
export { pluralRu, formatInt, formatMoney } from './text.ts';
export { RICH_MAX_CHARS, safeHref, normalizeRich, isRichDoc, plainToRich, richToPlain, richToHtml } from './rich.ts';
export { SELLER_MARKUP, GIFTS_ACCENT, sellerFor, applyMarkup, clampMarkup } from './seller.ts';
export { MIME_OF, svgDataUri, bytesToDataUrl, dataUrlToBytes, imageKind, imageSize, placeholderImage } from './image.ts';
export { ITEM_FIELDS, TEMPLATES, STATIC_BLOCKS, ITEM_BLOCKS, templateById, templateHasField } from './templates.ts';
export { TEXT_MAX, blockDefForKey, imagesForKey, validateOverrides, applyOverrides, diffOverrideKeys } from './overrides.ts';
export { DEFAULT_VALIDITY_DAYS, MAX_VALIDITY_DAYS, makeSnapshot, reprice, publicView, validityHorizon } from './snapshot.ts';
export { imprintQuoteFromCalc } from './imprint.ts';
export { defaultIntro, defaultTerms, disclaimerText, resolveDocument, blockByKey, itemBlockByKey } from './resolve.ts';
export { HEARTBEAT_SECONDS, MAX_GAP_MS, summarizeSession, summarizeEvents, formatDuration } from './analytics.ts';
export { freezeDeep, newVersion, copyVersion, diffVersions, lineageTree } from './lineage.ts';
export { xmlEscape } from './xml.ts';
export { crc32, bytesConcat, zipStore, zipList, zipRead } from './zip.ts';
export { buildXlsx } from './xlsx.ts';
export { buildDocx } from './docx.ts';
export type { DocxImage } from './docx.ts';
export { KP_CSS } from './kp-css.ts';
export { renderHtml, kpStyles, printHtml } from './html.ts';
export {
  CABINET_KEY,
  CabinetError,
  MAX_ATTEMPTS,
  ATTEMPT_WINDOW_MS,
  ACCESS_TTL_MS,
  MAX_ASSETS,
  MAX_IMAGE_BYTES,
  MAX_EXPIRY_DAYS,
  MAX_EMAILS,
  emptyCabinet,
  loadCabinet,
  randomToken,
  defaultSettings,
  createDraft,
  saveOverrides,
  saveSettings,
  checkUpload,
  addAsset,
  finalize,
  copyToDraft,
  publish,
  revoke,
  cover,
  unlock,
  publicDocument,
  publicVersion,
  recordEvents,
  noticesFor,
  markNoticesRead,
} from './cabinet.ts';
export {
  STATUS_LABEL,
  CTA_LABEL,
  proposalsCountLabel,
  statusOf,
  listFor,
  noticeViews,
  previewOf,
  historyOf,
  analyticsOf,
  editorView,
  DOWNLOAD_FORMATS,
  fileMime,
  fileName,
  docxImages,
  buildFile,
} from './views.ts';
