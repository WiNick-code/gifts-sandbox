// Реестр контрольных параметров: какие требования модуль умеет проверять в PDF
// и как именно. Пресет (types.ts) хранит только выбранные экземпляры со значениями;
// что означает каждый ключ, как его измерять и как описывать нарушение, решает
// эта таблица. Новый тип параметра появляется здесь — вместе с тестом (test/params.test.ts);
// состав и значения параметров в пресетах — уже данные, их меняют в админке.
//
// Режимы (mode) — честная запись о том, что стоит за проверкой:
//   auto     — факт виден в структуре PDF (шрифты, dpi, толщина линии, цветовая модель);
//   estimate — оценка без рендеринга (плотность заливок, поле до края, кегль вместо
//              высоты букв): по умолчанию предупреждение, не блокирует заказ;
//   manual   — автоматически не проверить: пункт показывается технологу со значением ТТ.

import type { ColorModel, IssueSeverity, LayoutFacts, LayoutIssue, PresetParameter } from './types.ts';
import { COLOR_MODEL_LABELS, fmtNum, humanModels, layoutIssue } from './issues.ts';

export type ParamMode = 'auto' | 'estimate' | 'manual';
export type ParamKind = 'flag' | 'number' | 'enum' | 'text';

export interface ParamOption {
  value: string;
  label: string;
}

// Параметрам нужен контекст пресета: например, предел плашечных цветов зависит
// от того, какая цветовая модель задана в том же пресете.
export interface ParamContext {
  param(key: string): PresetParameter | undefined;
}

// Проверка получает собственное описание (def): строгость по умолчанию и границы — в нём.
export type ParamCheck = (
  def: ParamDef,
  facts: LayoutFacts,
  p: PresetParameter,
  ctx: ParamContext,
  noteIndex: number,
) => LayoutIssue[];

export interface ParamDef {
  key: string;
  title: string; // полное название — в редакторе пресета
  short: string; // короткая подпись — в сводках и таблицах
  kind: ParamKind;
  mode: ParamMode;
  unit?: string; // мм, dpi, %
  direction?: 'min' | 'max'; // для чисел: «от» или «не более»
  min?: number;
  max?: number;
  options?: ParamOption[]; // для enum — допустимые значения
  defaultSeverity: IssueSeverity;
  severities: IssueSeverity[]; // что администратор может выбрать в пресете
  defaultValue?: number | string | string[]; // значение новой строки «Добавить параметр»
  common?: boolean; // входит в базовый набор нового пресета
  hint: string; // администратору: что измеряется и в чём ограничение
  issueIds: string[]; // id пунктов, которые параметр порождает
  check: ParamCheck;
}

const paramNumber = (p: PresetParameter): number => (typeof p.value === 'number' ? p.value : NaN);
const paramSeverity = (p: PresetParameter, def: ParamDef): IssueSeverity => p.severity ?? def.defaultSeverity;
const paramModels = (p: PresetParameter | undefined): ColorModel[] =>
  Array.isArray(p?.value) ? (p.value as ColorModel[]) : [];

// Предел плашечных цветов: формулировка зависит от того, печатает ли технология
// по каталогу исполнителя (там счёт идёт на цвета каталога, а не на Pantone).
function tooManySpots(
  spots: string[],
  limit: number,
  catalog: boolean,
  severity: IssueSeverity,
  parameter: string,
): LayoutIssue {
  const message = catalog
    ? `Технология предполагает ${limit === 1 ? '1 цвет' : `не более ${limit} цветов`} по каталогу — в макете цветов больше (${spots.join(', ')})`
    : `Плашечных цветов больше допустимого (${spots.join(', ')})`;
  return layoutIssue('too-many-spot-colors', severity, message, `не более ${limit}`, `${spots.length}`, parameter);
}

// Числовой порог «факт не ниже / не выше значения»: одна механика у линий, dpi, поля.
function thresholdCheck(
  def: ParamDef,
  p: PresetParameter,
  raw: number | null,
  issueId: string,
  message: string,
  expected: (v: number) => string,
  actual: (fact: number) => string,
): LayoutIssue[] {
  const v = paramNumber(p);
  if (!Number.isFinite(v) || raw == null) return [];
  const breach = def.direction === 'max' ? raw > v : raw < v;
  if (!breach) return [];
  return [layoutIssue(issueId, paramSeverity(p, def), message, expected(v), actual(raw), p.key)];
}

// Пункт, который автоматика не проверяет: значение ТТ показывается технологу.
function manualThreshold(issueId: string, p: PresetParameter, text: (v: number) => string): LayoutIssue[] {
  const v = paramNumber(p);
  if (!Number.isFinite(v)) return [];
  return [layoutIssue(issueId, 'manual', text(v) + ' (проверяет технолог)', undefined, undefined, p.key)];
}

export const COLOR_MODEL_OPTIONS: ParamOption[] = (Object.keys(COLOR_MODEL_LABELS) as ColorModel[]).map((m) => ({
  value: m,
  label: COLOR_MODEL_LABELS[m],
}));

export const isColorModel = (v: unknown): v is ColorModel =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(COLOR_MODEL_LABELS, v);

export const PARAM_MODE_LABELS: Record<ParamMode, string> = {
  auto: 'проверяется автоматически',
  estimate: 'оценка по содержимому файла',
  manual: 'проверяет технолог',
};

const ERROR_OR_WARNING: IssueSeverity[] = ['error', 'warning'];
const WARNING_OR_ERROR: IssueSeverity[] = ['warning', 'error'];
const MANUAL_ONLY: IssueSeverity[] = ['manual'];

const mmExpected = (v: number): string => `не менее ${fmtNum(v)} мм`;
const mmActual = (fact: number): string => `${fmtNum(fact)} мм`;

export const PARAMS: ParamDef[] = [
  {
    key: 'fonts-to-curves',
    title: 'Шрифты переведены в кривые',
    short: 'шрифты в кривых',
    kind: 'flag',
    mode: 'auto',
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    common: true,
    hint: 'Текст должен быть превращён в контуры. Каждый найденный в файле шрифт — несоответствие.',
    issueIds: ['fonts-not-curves'],
    check: (def, facts, p) => {
      if (!facts.fonts.length) return [];
      return [
        layoutIssue(
          'fonts-not-curves',
          paramSeverity(p, def),
          `Шрифты не переведены в кривые: ${facts.fonts.map((f) => f.name).join(', ')}`,
          'все шрифты — в кривых',
          `${facts.fonts.length} шт.`,
          p.key,
        ),
      ];
    },
  },
  {
    key: 'no-transparency',
    title: 'Без прозрачности',
    short: 'без прозрачности',
    kind: 'flag',
    mode: 'auto',
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    common: true,
    hint: 'Прозрачность, мягкие маски (SMask) и режимы наложения запрещены. Видно в графических состояниях PDF.',
    issueIds: ['transparency'],
    check: (def, facts, p) =>
      facts.hasTransparency
        ? [
            layoutIssue(
              'transparency',
              paramSeverity(p, def),
              'Использована прозрачность (SMask, ca/CA, режим наложения) — запрещена',
              'без прозрачности',
              undefined,
              p.key,
            ),
          ]
        : [],
  },
  {
    key: 'no-gradients',
    title: 'Без градиентов и эффектов',
    short: 'без градиентов',
    kind: 'flag',
    mode: 'auto',
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    common: true,
    hint: 'Градиенты (шейдинги), тени и линзы запрещены. В файле проверяются шейдинги.',
    issueIds: ['gradients'],
    check: (def, facts, p) =>
      facts.hasGradients
        ? [
            layoutIssue(
              'gradients',
              paramSeverity(p, def),
              'В макете использован градиент — эффекты запрещены техтребованиями',
              'без градиентов и эффектов (градиент, прозрачность, тень, линза)',
              undefined,
              p.key,
            ),
          ]
        : [],
  },
  {
    key: 'no-hidden-layers',
    title: 'Без скрытых слоёв',
    short: 'без скрытых слоёв',
    kind: 'flag',
    mode: 'auto',
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    common: true,
    hint: 'Невидимые и заблокированные объекты запрещены. Слои без скрытых — предупреждение, видимость проверит технолог.',
    issueIds: ['hidden-layers', 'optional-content'],
    check: (def, facts, p) => {
      if (facts.hasHiddenLayers) {
        return [
          layoutIssue(
            'hidden-layers',
            paramSeverity(p, def),
            'Файл содержит скрытые слои — невидимые и заблокированные объекты запрещены',
            'без скрытых слоёв',
            undefined,
            p.key,
          ),
        ];
      }
      if (facts.hasOptionalContent) {
        return [
          layoutIssue(
            'optional-content',
            'warning',
            'Файл содержит слои (optional content) — видимость слоёв проверит технолог',
            undefined,
            undefined,
            p.key,
          ),
        ];
      }
      return [];
    },
  },
  {
    key: 'min-raster-dpi',
    title: 'Разрешение растра',
    short: 'растр',
    kind: 'number',
    mode: 'auto',
    unit: 'dpi',
    direction: 'min',
    min: 50,
    max: 4800,
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    defaultValue: 300,
    common: true,
    hint: 'Пиксели изображений делятся на размер размещения на странице — разрешение в масштабе 1:1.',
    issueIds: ['low-dpi', 'dpi-unknown'],
    check: (def, facts, p) => {
      const minDpi = paramNumber(p);
      if (!Number.isFinite(minDpi)) return [];
      const out: LayoutIssue[] = [];
      const bad = facts.images.filter((im) => im.dpi != null && im.dpi < minDpi);
      if (bad.length) {
        const worst = bad.reduce((a, b) => ((a.dpi ?? 0) < (b.dpi ?? 0) ? a : b));
        out.push(
          layoutIssue(
            'low-dpi',
            paramSeverity(p, def),
            `Разрешение растровых изображений ниже требуемого (${bad.length} шт.)`,
            `не менее ${fmtNum(minDpi)} dpi в масштабе 1:1`,
            `${fmtNum(worst.dpi ?? 0)} dpi (${worst.widthPx}×${worst.heightPx} px)`,
            p.key,
          ),
        );
      }
      for (const im of facts.images.filter((im) => im.dpi == null)) {
        out.push(
          layoutIssue(
            'dpi-unknown',
            'warning',
            `Разрешение изображения не удалось определить (нет матрицы размещения) — проверит технолог (${im.widthPx}×${im.heightPx} px)`,
            undefined,
            undefined,
            p.key,
          ),
        );
      }
      return out;
    },
  },
  {
    key: 'color-model',
    title: 'Цветовая модель',
    short: 'цветовая модель',
    kind: 'enum',
    mode: 'auto',
    options: COLOR_MODEL_OPTIONS,
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    defaultValue: ['pantone-c'],
    common: true,
    hint: 'Какие цветовые модели допускает технология. RGB запрещён всегда, кроме модели «цвет — от материала».',
    issueIds: ['rgb-not-allowed', 'cmyk-not-allowed', 'no-spot-colors', 'need-catalog-color', 'spot-in-cmyk', 'too-many-spot-colors'],
    check: (def, facts, p, ctx) => {
      const allowed = paramModels(p);
      if (!allowed.length || allowed.includes('none')) return []; // лазер: цвет зависит от материала
      const sev = paramSeverity(p, def);
      const out: LayoutIssue[] = [];
      const usedRGB = facts.colorSpaces.includes('DeviceRGB');
      const usedCMYK = facts.colorSpaces.includes('DeviceCMYK');
      const spots = facts.spotColorNames;
      const colored = usedRGB || usedCMYK || spots.length > 0;

      if (usedRGB) {
        out.push(
          layoutIssue(
            'rgb-not-allowed',
            sev,
            'В макете использован RGB — технология не печатает в этой цветовой модели',
            humanModels(allowed),
            'RGB',
            p.key,
          ),
        );
      }
      if (usedCMYK && !allowed.includes('cmyk') && !allowed.includes('cmyk-white')) {
        out.push(
          layoutIssue(
            'cmyk-not-allowed',
            sev,
            'В макете использован CMYK — технология требует иное',
            humanModels(allowed),
            'CMYK',
            p.key,
          ),
        );
      }

      // Технология печатает по Pantone, а в макете только триадные краски (RGB/CMYK)
      // и ни одного плашечного цвета. Чисто чёрно-серый вектор цветом не считаем.
      if (allowed.includes('pantone-c') && (usedRGB || usedCMYK) && spots.length === 0) {
        out.push(
          layoutIssue(
            'no-spot-colors',
            sev,
            'В макете нет плашечных цветов — технология печатает по Pantone C',
            humanModels(allowed),
            'плашечные цвета не найдены',
            p.key,
          ),
        );
      }

      // Каталог исполнителя: один цвет; предел можно задать отдельным параметром.
      if (allowed.includes('catalog')) {
        if (colored && spots.length === 0) {
          out.push(
            layoutIssue(
              'need-catalog-color',
              sev,
              'Плашечный цвет не найден — технология печатает 1 цветом по каталогу',
              humanModels(allowed),
              'плашечные цвета не найдены',
              p.key,
            ),
          );
        }
        if (!ctx.param('max-spot-colors') && spots.length > 1) {
          out.push(tooManySpots(spots, 1, true, sev, p.key));
        }
      }

      // В CMYK/CMYK+White макетах плашечные цвета — вопрос согласования, White допустим.
      if ((allowed.includes('cmyk') || allowed.includes('cmyk-white')) && spots.length > 0) {
        const foreign = spots.filter((n) => !/^white$/i.test(n));
        if (foreign.length) {
          out.push(
            layoutIssue(
              'spot-in-cmyk',
              'warning',
              `Плашечные цвета (${foreign.join(', ')}) в CMYK-макете — технолог согласует перевод в CMYK`,
              'CMYK' + (allowed.includes('cmyk-white') ? ' (+White)' : ''),
              foreign.join(', '),
              p.key,
            ),
          );
        }
      }
      return out;
    },
  },
  {
    key: 'max-spot-colors',
    title: 'Максимум плашечных цветов',
    short: 'цветов',
    kind: 'number',
    mode: 'auto',
    unit: 'шт.',
    direction: 'max',
    min: 1,
    max: 16,
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    defaultValue: 1,
    hint: 'Сколько плашечных цветов (Separation/DeviceN) разрешено в макете. Для каталога исполнителя без этого параметра — 1.',
    issueIds: ['too-many-spot-colors'],
    check: (def, facts, p, ctx) => {
      const limit = paramNumber(p);
      const spots = facts.spotColorNames;
      if (!Number.isFinite(limit) || spots.length <= limit) return [];
      return [
        tooManySpots(
          spots,
          limit,
          paramModels(ctx.param('color-model')).includes('catalog'),
          paramSeverity(p, def),
          p.key,
        ),
      ];
    },
  },
  {
    key: 'min-line',
    title: 'Мин. толщина линий (позитивы)',
    short: 'позитивы',
    kind: 'number',
    mode: 'auto',
    unit: 'мм',
    direction: 'min',
    min: 0.01,
    max: 50,
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    defaultValue: 0.3,
    hint: 'Толщина штриха (оператор w) с учётом матрицы трансформации страницы. 1 пункт = 0,3528 мм.',
    issueIds: ['thin-lines'],
    check: (def, facts, p) =>
      thresholdCheck(def, p, facts.minLineWidthMm, 'thin-lines', 'Толщина линий ниже минимума технологии', mmExpected, mmActual),
  },
  {
    key: 'min-element',
    title: 'Мин. размер одиночного элемента',
    short: 'элементы',
    kind: 'number',
    mode: 'manual',
    unit: 'мм',
    direction: 'min',
    min: 0.01,
    max: 100,
    defaultSeverity: 'manual',
    severities: MANUAL_ONLY,
    defaultValue: 0.3,
    hint: 'Размер изолированного элемента по содержимому файла не измерить (нужен рендер): значение ТТ показывается технологу.',
    issueIds: ['min-element'],
    check: (_def, _facts, p) => manualThreshold('min-element', p, (v) => `Одиночный элемент — не менее ${fmtNum(v)} мм`),
  },
  {
    key: 'min-letter-height',
    title: 'Мин. высота букв',
    short: 'буквы',
    kind: 'number',
    mode: 'estimate',
    unit: 'мм',
    direction: 'min',
    min: 0.5,
    max: 100,
    defaultSeverity: 'error',
    severities: ERROR_OR_WARNING,
    defaultValue: 5,
    hint: 'Считается по кеглю шрифта: кегль — верхняя граница высоты букв, буквы ниже кегля тем более.',
    issueIds: ['small-text'],
    check: (def, facts, p) =>
      thresholdCheck(
        def,
        p,
        facts.minTextHeightMm,
        'small-text',
        'Высота букв ниже минимума технологии (по кеглю шрифта)',
        mmExpected,
        (fact) => `кегль ${fmtNum(fact)} мм`,
      ),
  },
  {
    key: 'min-knockout',
    title: 'Мин. ширина выворотки',
    short: 'выворотка',
    kind: 'number',
    mode: 'manual',
    unit: 'мм',
    direction: 'min',
    min: 0.01,
    max: 50,
    defaultSeverity: 'manual',
    severities: MANUAL_ONLY,
    defaultValue: 0.3,
    hint: 'Автоматически не проверяется: значение ТТ показывается технологу в протоколе.',
    issueIds: ['knockout'],
    check: (_def, _facts, p) => manualThreshold('knockout', p, (v) => `Выворотка — не менее ${fmtNum(v)} мм`),
  },
  {
    key: 'bleed',
    title: 'Вылет за линию реза',
    short: 'вылет',
    kind: 'number',
    mode: 'manual',
    unit: 'мм',
    direction: 'min',
    min: 0.5,
    max: 50,
    defaultSeverity: 'manual',
    severities: MANUAL_ONLY,
    defaultValue: 2,
    hint: 'Автоматически не проверяется (нужен рендер). Значение показывается технологу.',
    issueIds: ['bleed'],
    check: (_def, _facts, p) => manualThreshold('bleed', p, (v) => `Вылет за линию реза — не менее ${fmtNum(v)} мм`),
  },
  {
    key: 'min-raster-density',
    title: 'Мин. плотность растра',
    short: 'плотность растра',
    kind: 'number',
    mode: 'estimate',
    unit: '%',
    direction: 'min',
    min: 1,
    max: 100,
    defaultSeverity: 'warning',
    severities: WARNING_OR_ERROR,
    defaultValue: 20,
    hint: 'Оценка по заливкам: минимальный положительный компонент краски. Белую (нулевую) заливку растром не считаем.',
    issueIds: ['low-density'],
    check: (def, facts, p) =>
      thresholdCheck(
        def,
        p,
        facts.minFillDensityPct,
        'low-density',
        'Плотность растра ниже требуемой (оценка по заливкам)',
        (v) => `от ${fmtNum(v)}%`,
        (fact) => `${fmtNum(fact)}%`,
      ),
  },
  {
    key: 'max-ink-sum',
    title: 'Макс. сумма красок',
    short: 'сумма красок',
    kind: 'number',
    mode: 'estimate',
    unit: '%',
    direction: 'max',
    min: 100,
    max: 400,
    defaultSeverity: 'warning',
    severities: WARNING_OR_ERROR,
    defaultValue: 330,
    hint: 'Оценка суммы C+M+Y+K по заливкам CMYK в макете.',
    issueIds: ['high-ink-sum'],
    check: (def, facts, p) =>
      thresholdCheck(
        def,
        p,
        facts.maxInkSumPct,
        'high-ink-sum',
        'Сумма красок CMYK выше максимума (оценка по заливкам)',
        (v) => `не более ${fmtNum(v)}%`,
        (fact) => `${fmtNum(fact)}%`,
      ),
  },
  {
    key: 'min-guard-field',
    title: 'Охранное поле от края',
    short: 'поле',
    kind: 'number',
    mode: 'estimate',
    unit: 'мм',
    direction: 'min',
    min: 0.5,
    max: 100,
    defaultSeverity: 'warning',
    severities: WARNING_OR_ERROR,
    defaultValue: 3,
    hint: 'Оценка по границам контента на странице: расстояние от контента до края MediaBox.',
    issueIds: ['guard-field'],
    check: (def, facts, p) =>
      thresholdCheck(
        def,
        p,
        facts.minMarginMm,
        'guard-field',
        'Охранное поле до края меньше требуемого (оценка по границам контента)',
        mmExpected,
        (fact) => `≈ ${fmtNum(fact)} мм`,
      ),
  },
  {
    key: 'manual-note',
    title: 'Пункт для технолога',
    short: 'технолог',
    kind: 'text',
    mode: 'manual',
    defaultSeverity: 'manual',
    severities: MANUAL_ONLY,
    defaultValue: '',
    hint: 'Формулировка требования, которую автоматика не проверяет. Технолог видит её в протоколе вместе со значением.',
    issueIds: ['note'],
    check: (_def, _facts, p, _ctx, noteIndex) => {
      const text = typeof p.value === 'string' ? p.value.trim() : '';
      if (!text) return [];
      return [layoutIssue(`note-${noteIndex}`, 'manual', text, undefined, undefined, p.key)];
    },
  },
];

export const PARAMS_BY_KEY: Map<string, ParamDef> = new Map(PARAMS.map((d) => [d.key, d]));
