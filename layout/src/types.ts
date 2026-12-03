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

export interface CommonSpec {
  fileFormat: 'pdf';
  fontsToCurves: boolean;
  // Запрещённые эффекты — для сообщений проверки (градиент, прозрачность, тень, линза).
  forbiddenEffects: string[];
  minRasterDpi: number;
  manualNotes: string[];
}

export interface TechRequirements {
  minLineMm?: number; // позитивы (линии)
  minElementMm?: number; // мин. размер элемента
  minKnockoutMm?: number; // выворотка — без рендеринга не проверяется, показывается технологу
  minLetterHeightMm?: number; // высота букв
  minRasterDpi?: number; // если технология допускает ниже общего (например 160 у шаров)
  minRasterDensityPct?: number; // плотность растра от N%
  maxInkSumPct?: number; // сумма красок CMYK ≤ N%
  colorModels: ColorModel[];
  maxSpotColors?: number; // максимум плашечных цветов
  guardFieldMm?: number; // охранное поле от края
  bleedMm?: number; // вылет
}

export interface LayoutSpec {
  id: string; // 'SH' — стабильный ключ, на него ссылаются корзина и кабинет
  name: string; // «Шелкография, 1 цвет»
  codes: string; // коды с gifts.ru: «SH1–SH3»
  group: string; // «Шелкография» — для группировки в селекторе
  prototypeMethod?: string; // маппинг на метод прототипа: silk | laser | dtf | embroidery
  requirements: TechRequirements;
  notes: string[]; // пункты, которые проверяет технолог
}

export interface SpecsCatalog {
  common: CommonSpec;
  technologies: LayoutSpec[];
}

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

export type IssueSeverity = 'error' | 'warning' | 'manual';
// manual — пункт ТТ, который без рендеринга автоматически не проверить; его смотрит технолог.

export interface LayoutIssue {
  id: string; // стабильный slug: 'fonts-not-curves', 'thin-lines'…
  severity: IssueSeverity;
  message: string;
  expected?: string; // «не менее 0,3 мм»
  actual?: string; // «0,2 мм»
}

export interface CheckResult {
  ok: boolean; // нет пунктов severity='error'
  issues: LayoutIssue[];
}

// Отчёт целиком — его бэкенд сохраняет в кабинете (кеш проверок) и в заказе.
export interface LayoutCheckReport {
  techId: string;
  techName: string;
  checkedAt: string; // ISO
  ok: boolean;
  issues: LayoutIssue[];
  specFingerprint: string; // отпечаток ТТ: изменились требования → кеш недействителен
}
