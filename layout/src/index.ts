// Публичный API модуля проверки макетов (без зависимостей от Node — пригодно для браузера).
// load.ts и scenario.ts сюда не входят: первая читает сид с диска, второй — автомат
// состояния сервиса модуля (им пользуются layout-service и его тесты напрямую).
export * from './types.ts';
export * from './issues.ts';
export * from './params.ts';
export * from './preset.ts';
export * from './pdf.ts';
export * from './analyze.ts';
export * from './check.ts';
