// Факты макета для тестов проверки: «чистый» набор, в котором нет ни одного нарушения,
// и переопределения под конкретный пункт. Так тесты параметров не зависят от PDF-файлов.

import type { LayoutFacts } from '../src/types.ts';

export function makeFacts(overrides: Partial<LayoutFacts> = {}): LayoutFacts {
  return {
    ok: true,
    encrypted: false,
    pageCount: 1,
    fonts: [],
    images: [],
    colorSpaces: [],
    spotColorNames: [],
    hasTransparency: false,
    hasGradients: false,
    hasHiddenLayers: false,
    hasOptionalContent: false,
    minLineWidthMm: null,
    minTextHeightMm: null,
    minFillDensityPct: null,
    maxInkSumPct: null,
    minMarginMm: null,
    warnings: [],
    ...overrides,
  };
}
