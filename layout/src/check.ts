// Сопоставление фактов макета с техтребованиями технологии. Чистая функция без состояния —
// один и тот же код работает в бэкенде, тестах и браузерной демо-странице.
//
// Честное разделение: то, что видно в структуре PDF (шрифты, цветовые модели, dpi,
// прозрачность, градиенты, скрытые слои, толщина линий, кегль), — «error»;
// оценки без рендеринга (плотность заливок, сумма красок, охранное поле) — «warning»;
// пункты, которые принципиально проверяет технолог (выворотка, пересечения, вылет),
// — «manual» и всегда присутствуют в отчёте. Прошел проверку = нет «error».

import type {
  CheckResult,
  ColorModel,
  CommonSpec,
  LayoutFacts,
  LayoutIssue,
  LayoutSpec,
} from './types.ts';

const fmt = (n: number): string =>
  n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function issue(id: string, severity: LayoutIssue['severity'], message: string, expected?: string, actual?: string): LayoutIssue {
  return { id, severity, message, ...(expected != null ? { expected } : {}), ...(actual != null ? { actual } : {}) };
}

function humanModels(models: ColorModel[]): string {
  const names: Record<ColorModel, string> = {
    'pantone-c': 'плашечные цвета Pantone C',
    cmyk: 'полноцвет CMYK',
    'cmyk-white': 'CMYK + White',
    catalog: 'цвет по каталогу исполнителя',
    none: 'цвет не нормируется',
  };
  return models.map((m) => names[m]).join(' или ');
}

// ---- отпечаток спецификации ----
// Отчёты кешируются по паре (содержимое макета, технология); если требования изменят
// (следующий этап — правки в БД), отпечаток не совпадёт и проверка пересчитается.
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}

export function specFingerprint(spec: LayoutSpec, common: CommonSpec): string {
  const s = stableStringify({ spec, common });
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// ---- цветовые модели ----

function colorModelIssues(facts: LayoutFacts, spec: LayoutSpec): LayoutIssue[] {
  const allowed = spec.requirements.colorModels;
  if (allowed.includes('none')) return []; // лазер: цвет зависит от материала

  const out: LayoutIssue[] = [];
  const usedRGB = facts.colorSpaces.includes('DeviceRGB');
  const usedCMYK = facts.colorSpaces.includes('DeviceCMYK');
  const spots = facts.spotColorNames;
  const colored = usedRGB || usedCMYK || spots.length > 0;

  if (usedRGB) {
    out.push(issue('rgb-not-allowed', 'error',
      'В макете использован RGB — технология не печатает в этой цветовой модели',
      humanModels(allowed), 'RGB'));
  }
  if (usedCMYK && !allowed.includes('cmyk') && !allowed.includes('cmyk-white')) {
    out.push(issue('cmyk-not-allowed', 'error',
      'В макете использован CMYK — технология требует иное',
      humanModels(allowed), 'CMYK'));
  }

  if (allowed.includes('pantone-c')) {
    if (colored && spots.length === 0 && !usedRGB && !usedCMYK) {
      out.push(issue('no-spot-colors', 'error',
        'В макете нет плашечных цветов — технология печатает по Pantone C',
        humanModels(allowed), 'плашечные цвета не найдены'));
    }
    const max = spec.requirements.maxSpotColors;
    if (max != null && spots.length > max) {
      out.push(issue('too-many-spot-colors', 'error',
        `Плашечных цветов больше допустимого (${spots.join(', ')})`,
        `не более ${max}`, `${spots.length}`));
    }
  }

  if (allowed.includes('catalog')) {
    const max = spec.requirements.maxSpotColors ?? 1;
    if (spots.length > max) {
      out.push(issue('too-many-spot-colors', 'error',
        `Технология предполагает ${max === 1 ? '1 цвет' : `не более ${max} цветов`} по каталогу — в макете цветов больше (${spots.join(', ')})`,
        `не более ${max}`, `${spots.length}`));
    }
    if (colored && spots.length === 0) {
      out.push(issue('need-catalog-color', 'error',
        'Плашечный цвет не найден — технология печатает 1 цветом по каталогу',
        humanModels(allowed), 'плашечные цвета не найдены'));
    }
  }

  // В CMYK/CMYK+White макетах плашечные цвета — вопрос согласования, White допустим.
  if ((allowed.includes('cmyk') || allowed.includes('cmyk-white')) && spots.length > 0) {
    const foreign = spots.filter((n) => !/^white$/i.test(n));
    if (foreign.length) {
      out.push(issue('spot-in-cmyk', 'warning',
        `Плашечные цвета (${foreign.join(', ')}) в CMYK-макете — технолог согласует перевод в CMYK`,
        'CMYK' + (allowed.includes('cmyk-white') ? ' (+White)' : ''), foreign.join(', ')));
    }
  }
  return out;
}

// ---- точка входа проверки ----

export function checkLayout(facts: LayoutFacts, spec: LayoutSpec, common: CommonSpec): CheckResult {
  const issues: LayoutIssue[] = [];

  // Файл не читается — единственный пункт, дальше проверять нечего.
  if (!facts.ok) {
    return { ok: false, issues: [issue('pdf-unreadable', 'error', `Файл не удалось прочитать как PDF: ${facts.parseError ?? 'ошибка разбора'}`)] };
  }
  if (facts.encrypted) {
    issues.push(issue('encrypted', 'error',
      'Файл зашифрован — снимите защиту и загрузите снова', 'PDF без защиты'));
  }

  // Общие требования ко всем макетам.
  if (common.fontsToCurves && facts.fonts.length > 0) {
    issues.push(issue('fonts-not-curves', 'error',
      `Шрифты не переведены в кривые: ${facts.fonts.map((f) => f.name).join(', ')}`,
      'все шрифты — в кривых', `${facts.fonts.length} шт.`));
  }
  if (facts.hasGradients) {
    issues.push(issue('gradients', 'error',
      `В макете использован градиент — эффекты запрещены (${common.forbiddenEffects.join(', ')})`,
      `без эффектов: ${common.forbiddenEffects.join(', ')}`));
  }
  if (facts.hasTransparency) {
    issues.push(issue('transparency', 'error',
      'Использована прозрачность (SMask, ca/CA, режим наложения) — запрещена',
      'без прозрачности'));
  }
  if (facts.hasHiddenLayers) {
    issues.push(issue('hidden-layers', 'error',
      'Файл содержит скрытые слои — невидимые и заблокированные объекты запрещены',
      'без скрытых слоёв'));
  } else if (facts.hasOptionalContent) {
    issues.push(issue('optional-content', 'warning',
      'Файл содержит слои (optional content) — видимость слоёв проверит технолог'));
  }

  // Разрешение растра.
  const minDpi = spec.requirements.minRasterDpi ?? common.minRasterDpi;
  const badImages = facts.images.filter((im) => im.dpi != null && im.dpi < minDpi);
  if (badImages.length) {
    const worst = badImages.reduce((a, b) => ((a.dpi ?? 0) < (b.dpi ?? 0) ? a : b));
    issues.push(issue('low-dpi', 'error',
      `Разрешение растровых изображений ниже требуемого (${badImages.length} шт.)`,
      `не менее ${minDpi} dpi в масштабе 1:1`,
      `${fmt(worst.dpi ?? 0)} dpi (${worst.widthPx}×${worst.heightPx} px)`));
  }
  for (const im of facts.images.filter((im) => im.dpi == null)) {
    issues.push(issue('dpi-unknown', 'warning',
      `Разрешение изображения не удалось определить (нет матрицы размещения) — проверит технолог (${im.widthPx}×${im.heightPx} px)`));
  }

  // Цветовые модели технологии.
  issues.push(...colorModelIssues(facts, spec));

  // Геометрия: толщина линий/элементов.
  const minStroke = [spec.requirements.minLineMm, spec.requirements.minElementMm]
    .filter((x): x is number => x != null)
    .reduce((a, b) => Math.min(a, b), Infinity);
  if (minStroke !== Infinity && facts.minLineWidthMm != null && facts.minLineWidthMm < minStroke) {
    issues.push(issue('thin-lines', 'error',
      'Толщина линий/элементов ниже минимума технологии',
      `не менее ${fmt(minStroke)} мм`, `${fmt(facts.minLineWidthMm)} мм`));
  }

  // Высота букв (по кеглю — верхняя граница: если даже кегль меньше, буквы тем более).
  const minLetter = spec.requirements.minLetterHeightMm;
  if (minLetter != null && facts.minTextHeightMm != null && facts.minTextHeightMm < minLetter) {
    issues.push(issue('small-text', 'error',
      'Высота букв ниже минимума технологии (по кеглю шрифта)',
      `не менее ${fmt(minLetter)} мм`, `кегль ${fmt(facts.minTextHeightMm)} мм`));
  }

  // Оценки без рендеринга — предупреждения, а не блокировка.
  const minDensity = spec.requirements.minRasterDensityPct;
  if (minDensity != null && facts.minFillDensityPct != null && facts.minFillDensityPct < minDensity) {
    issues.push(issue('low-density', 'warning',
      'Плотность растра ниже требуемой (оценка по заливкам)',
      `от ${fmt(minDensity)}%`, `${fmt(facts.minFillDensityPct)}%`));
  }
  const maxInk = spec.requirements.maxInkSumPct;
  if (maxInk != null && facts.maxInkSumPct != null && facts.maxInkSumPct > maxInk) {
    issues.push(issue('high-ink-sum', 'warning',
      'Сумма красок CMYK выше максимума (оценка по заливкам)',
      `не более ${fmt(maxInk)}%`, `${fmt(facts.maxInkSumPct)}%`));
  }
  const guard = spec.requirements.guardFieldMm;
  if (guard != null && facts.minMarginMm != null && facts.minMarginMm < guard) {
    issues.push(issue('guard-field', 'warning',
      'Охранное поле до края меньше требуемого (оценка по границам контента)',
      `не менее ${fmt(guard)} мм`, `≈ ${fmt(facts.minMarginMm)} мм`));
  }

  // Пункты, которые без рендеринга автоматически не проверить, — их смотрит технолог.
  if (spec.requirements.bleedMm != null) {
    issues.push(issue('bleed', 'manual',
      `Вылет за линию реза — не менее ${fmt(spec.requirements.bleedMm)} мм (проверяет технолог)`));
  }
  spec.notes.forEach((note, i) => {
    issues.push(issue(`note-${i + 1}`, 'manual', note));
  });
  common.manualNotes.forEach((note, i) => {
    issues.push(issue(`common-note-${i + 1}`, 'manual', note));
  });

  return { ok: !issues.some((i) => i.severity === 'error'), issues };
}
