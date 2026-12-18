// Файлы и печать КП в браузере: сервер отдаёт готовые Excel, Word и PDF (сохранение — ссылкой
// на объект), а страницу печати — HTML-ом; её открывает новое окно и зовёт диалог печати
// браузера («Сохранить как PDF»). Тот же приём, что у статического зеркала (web/proposal.html).

export function saveBlob(file) {
  const url = URL.createObjectURL(file.blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: file.filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function openPrint(html) {
  const w = window.open('', '_blank');
  if (!w) throw new Error('Браузер закрыл всплывающее окно — разрешите всплывающие окна и повторите');
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.addEventListener('load', () => setTimeout(() => w.print(), 250));
}
