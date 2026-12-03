// Публичный API модуля проверки макетов (без зависимостей от Node — пригодно для браузера).
// load.ts сюда не входит: загрузка справочника с диска — задача бэкенда и тестов.
export * from './types.ts';
export * from './pdf.ts';
export * from './analyze.ts';
export * from './check.ts';
