// Сопоставление фактов макета с пресетом техтребований. Чистая функция без состояния —
// один и тот же код работает в сервисе модуля, тестах и браузерных страницах.
//
// Состав проверки полностью задаётся пресетом: какие контрольные параметры в него
// входят и с какими значениями (реестр параметров — params.ts). От пресета не зависят
// только две вещи: файл вообще читается как PDF и не защищён паролем.
//
// Строгость пунктов: «error» — несоответствие (блокирует оформление), «warning» —
// оценка или «проверит технолог» (не блокирует), «manual» — пункт технолога.
// Прошел проверку = нет «error».

import type { CheckResult, LayoutFacts, LayoutIssue, LayoutPreset } from './types.ts';
import type { ParamContext } from './params.ts';
import { layoutIssue } from './issues.ts';
import { PARAMS_BY_KEY } from './params.ts';

export function checkLayout(facts: LayoutFacts, preset: LayoutPreset): CheckResult {
  const issues: LayoutIssue[] = [];

  // Файл не читается — единственный пункт, дальше проверять нечего.
  if (!facts.ok) {
    return {
      ok: false,
      issues: [layoutIssue('pdf-unreadable', 'error', `Файл не удалось прочитать как PDF: ${facts.parseError ?? 'ошибка разбора'}`)],
    };
  }
  if (facts.encrypted) {
    issues.push(layoutIssue('encrypted', 'error', 'Файл зашифрован — снимите защиту и загрузите снова', 'PDF без защиты'));
  }

  const parameters = Array.isArray(preset?.parameters) ? preset.parameters : [];
  const ctx: ParamContext = { param: (key) => parameters.find((p) => p.key === key) };
  let noteIndex = 0;
  for (const p of parameters) {
    const def = PARAMS_BY_KEY.get(p.key);
    if (!def) continue; // неизвестные ключи не проходят валидацию пресета
    if (p.key === 'manual-note') noteIndex += 1;
    issues.push(...def.check(def, facts, p, ctx, noteIndex));
  }

  return { ok: !issues.some((i) => i.severity === 'error'), issues };
}

export function countBySeverity(issues: LayoutIssue[]): Record<LayoutIssue['severity'], number> {
  const counts = { error: 0, warning: 0, manual: 0 };
  for (const i of issues) counts[i.severity] += 1;
  return counts;
}
