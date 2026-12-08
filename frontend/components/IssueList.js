// Пункты проверки макета — один список для корзины, диалога оформления и кабинета.
// Три вида пунктов: несоответствие (блокирует оформление), оценка (предупреждение),
// пункт для технолога. Формулировки приходят из внешнего модуля проверки макетов.

const ICON = {
  error: 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z',
  warning: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  manual: 'M15 12a3 3 0 11-6 0 3 3 0 016 0z M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z',
};
const TONE = {
  error: { icon: 'text-red-600', text: 'text-red-700' },
  warning: { icon: 'text-yellow-600', text: 'text-yellow-800' },
  manual: { icon: 'text-gray-400', text: 'text-gray-500' },
};

// «1 несоответствие, 2 несоответствия, 5 несоответствий»
function pluralRu(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
const countLabel = (severity, n) =>
  severity === 'error'
    ? `${n} ${pluralRu(n, 'несоответствие', 'несоответствия', 'несоответствий')}`
    : severity === 'warning'
      ? `${n} ${pluralRu(n, 'оценка', 'оценки', 'оценок')}`
      : `${n} ${pluralRu(n, 'пункт', 'пункта', 'пунктов')} проверит технолог`;

const MARK = { error: 'несоответствие', warning: 'оценка', manual: 'технолог' };

export function issueMark(severity) {
  return MARK[severity] ?? severity;
}

export default function IssueList({ issues, openByDefault = false }) {
  if (!issues?.length) return null;
  const groups = ['error', 'warning', 'manual']
    .map((severity) => [severity, issues.filter((i) => i.severity === severity)])
    .filter(([, list]) => list.length > 0);

  return (
    <details open={openByDefault} className="mt-2 text-xs border border-gray-200 rounded-lg bg-gray-50">
      <summary className="cursor-pointer px-3 py-1.5 text-gray-600 select-none">
        {groups.map(([severity, list], idx) => (
          <span key={severity}>
            {idx > 0 && ' · '}
            <span className={severity === 'error' ? 'text-red-600 font-medium' : severity === 'warning' ? 'text-yellow-700' : 'text-gray-500'}>
              {countLabel(severity, list.length)}
            </span>
          </span>
        ))}
      </summary>
      <ul className="px-3 pb-2 pt-1 space-y-1.5">
        {groups.map(([severity, list]) =>
          list.map((i, idx) => (
            <li key={severity + idx} className="flex gap-1.5">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                className={`w-3.5 h-3.5 mt-0.5 flex-shrink-0 ${TONE[severity].icon}`}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d={ICON[severity]} />
              </svg>
              <span className={TONE[severity].text}>
                {i.message}
                {i.expected && (
                  <span className="text-gray-600">
                    {' '}(требование: {i.expected}{i.actual ? `, в макете: ${i.actual}` : ''})
                  </span>
                )}
              </span>
            </li>
         )),
        )}
      </ul>
    </details>
  );
}
