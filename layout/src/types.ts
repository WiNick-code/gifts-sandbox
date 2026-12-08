// Типы модуля проверки макетов. Только типы — в браузерный бандл файл не входит
// (см. scripts/build-web.ts, как это устроено для engine/src/types.ts).

// Допустимая цветовая модель технологии нанесения:
//   pantone-c  — плашечные цвета Pantone C
//   cmyk       — полноцвет CMYK
//   cmyk-white — CMYK + White (белая подложка/подложка под краску)
//   catalog    — 1 цвет по каталогу исполнителя (флекс, флекстран, ленты)
//   none       — цвет не нормируется (лазер: цвет зависит от материала)
export type ColorModel = 'pantone-c' | 'cmyk' | 'cmyk-white' | 'catalog' | 'none';

// Распаковка FlateDecode инжектится снаружи: в Node это zlib.inflateSync,
// в браузере — DecompressionStream. Ядро от API платформы не зависит.
export type Inflate = (data: Uint8Array) => Promise<Uint8Array> | Uint8Array;

// ---- Пресеты техтребований ----
//
// Пресет — именованный набор контрольных параметров со значениями. Какие параметры
// вообще бывают, определяет реестр (params.ts); пресет хранит только выбранные
// экземпляры: ключ параметра, значение и (где допускает реестр) строгость.

export type IssueSeverity = 'error' | 'warning' | 'manual';
// error   — несоответствие: видно в структуре PDF, блокирует оформление заказа;
// warning — оценка без рендеринга (плотность, сумма красок, поле) или «проверит технолог»;
// manual  — пункт ТТ, который автоматически не проверить; его смотрит технолог.

export type ParamValue = number | string | string[];

export interface PresetParameter {
  key: string; // ключ из реестра: 'min-line', 'color-model', 'manual-note'…
  value?: ParamValue; // значение: число, список моделей или текст пункта (у флагов нет)
  severity?: IssueSeverity; // строгость в этом пресете; по умолчанию — из реестра
}

export interface LayoutPreset {
  id: string; // стабильный код: на него ссылаются корзина, кабинет и заказы
  name: string; // «Шелкография, 1 цвет»
  group: string; // «Шелкография» — для группировки в селекторах
  codes?: string; // коды с gifts.ru: «SH1–SH3»
  description?: string; // комментарий технолога к пресету
  prototypeMethod?: string; // маппинг на метод калькулятора прототипа: silk | laser | dtf | embroidery
  parameters: PresetParameter[]; // контрольные параметры пресета со значениями
}

export type PresetStatus = 'active' | 'archived';
// archived — не предлагается для новых строк; проверки и заказы по нему читаются.

// ---- Факты, извлечённые из PDF ----

export interface ImageFact {
  widthPx: number;
  heightPx: number;
  dpi: number | null; // с учётом матрицы вывода; null — размещение не найдено
  colorSpace: string;
  hasSoftMask: boolean;
}

export interface FontFact {
  name: string; // BaseFont
  subtype: string; // Type1, TrueType, Type0…
}

export interface LayoutFacts {
  ok: boolean; // файл распарсен (иначе проверке не с чем работать)
  parseError?: string;
  encrypted: boolean;
  pageCount: number;
  fonts: FontFact[]; // шрифты в файле → макет не в кривых
  images: ImageFact[];
  // Использованные цветовые модели: 'DeviceRGB', 'DeviceCMYK', 'DeviceGray',
  // 'Separation', 'DeviceN', 'Pattern'.
  colorSpaces: string[];
  spotColorNames: string[]; // имена плашечных цветов (Pantone…)
  hasTransparency: boolean; // ca/CA < 1, SMask, режимы наложения, группы прозрачности
  hasGradients: boolean; // шейдинги
  hasHiddenLayers: boolean; // скрытые опциональные слои (OCProperties → OFF)
  hasOptionalContent: boolean; // есть опциональные слои (видимость решает технолог)
  minLineWidthMm: number | null; // мин. толщина штриха (только штрихованные пути)
  minTextHeightMm: number | null; // мин. кегль текста
  minFillDensityPct: number | null; // мин. плотность заливки (оценка)
  maxInkSumPct: number | null; // макс. сумма красок CMYK (оценка)
  minMarginMm: number | null; // расстояние контента до края страницы (оценка)
  warnings: string[]; // пометки анализатора: непонятные фильтры, странные потоки
}

// ---- Результат проверки ----

export interface LayoutIssue {
  id: string; // стабильный slug: 'fonts-not-curves', 'thin-lines'…
  severity: IssueSeverity;
  message: string;
  expected?: string; // «не менее 0,3 мм»
  actual?: string; // «0,2 мм»
  parameter?: string; // ключ контрольного параметра, из которого вырос пункт
}

export interface CheckResult {
  ok: boolean; // нет пунктов severity='error'
  issues: LayoutIssue[];
}

// Отчёт целиком — его модуль хранит с проверкой, в сценарии и в заказе.
export interface LayoutCheckReport {
  presetId: string;
  presetName: string;
  presetVersion: number; // версия пресета на момент проверки
  presetFingerprint: string; // отпечаток параметров: изменились требования → другой отчёт
  checkedAt: string; // ISO
  ok: boolean;
  issues: LayoutIssue[];
}
