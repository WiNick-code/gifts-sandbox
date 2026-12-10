// Подсветка совпадений в результатах поиска приходит с бэкенда как HTML (<mark>…</mark>):
// поиск без Elasticsearch экранирует текст сам (backend/src/catalog-fallback.js), а
// Elasticsearch вставляет содержимое полей как есть. Здесь оставляем только теги <mark>,
// остальное экранируем — в страницу подсветка идёт через dangerouslySetInnerHTML.
const TOKEN = { '<mark>': '\u0001', '</mark>': '\u0002' };
const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

export function safeHighlight(html) {
  return String(html ?? '')
    .replace(/<mark>/g, () => TOKEN['<mark>'])
    .replace(/<\/mark>/g, () => TOKEN['</mark>'])
    // одиночный «&» экранируем, уже экранированные записи (&amp; и т. п.) — сохраняем
    .replace(/&(?!amp;|lt;|gt;|quot;|#39;)|[<>]/g, (ch) => ESCAPE[ch])
    .replace(/\u0001/g, '<mark>')
    .replace(/\u0002/g, '</mark>');
}
