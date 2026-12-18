// Экранирование для XML-частей XLSX и DOCX.

// Управляющие символы XML запрещает даже в экранированном виде — убираем (кроме таба и перевода строки).
const XML_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const XML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

export function xmlEscape(s: unknown): string {
  return String(s ?? '').replace(XML_CONTROL, '').replace(/[&<>"']/g, (ch) => XML_ENTITIES[ch]);
}
