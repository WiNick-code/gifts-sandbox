// Подсветка результатов поиска приходит с бэкенда HTML-ом. Поиск без Elasticsearch
// экранирует текст сам (backend/src/catalog-fallback.js), а Elasticsearch вставляет
// содержимое полей как есть — страница оставляет только <mark>, остальное экранирует
// (frontend/lib/safe-mark.js), прежде чем отдать подсветку в dangerouslySetInnerHTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../frontend/lib/safe-mark.js', import.meta.url), 'utf8');
// ESM-синтаксис в .js без «type» в манифесте фронтенда — в Node грузим из data:-URL
const load = async (): Promise<any> =>
  (await import('data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64'))).safeHighlight;

test('подсветка поиска: остаются только теги <mark>, остальной HTML экранируется', async () => {
  const safeHighlight = await load();
  assert.equal(safeHighlight('<mark>Терм</mark>ос 1л'), '<mark>Терм</mark>ос 1л');
  assert.equal(
    safeHighlight('<mark><b>жирный</b></mark>'),
    '<mark>&lt;b&gt;жирный&lt;/b&gt;</mark>',
    'чужие теги экранируются и внутри <mark>',
  );
  assert.equal(
    safeHighlight('<img src=x onerror=alert(1)>Кружка'),
    '&lt;img src=x onerror=alert(1)&gt;Кружка',
  );
  assert.equal(safeHighlight('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(safeHighlight('A & B'), 'A &amp; B');
  // текст, уже экранированный бэкендом, не экранируется второй раз
  assert.equal(safeHighlight('&#39;X&#39; &amp; Y'), '&#39;X&#39; &amp; Y');
  assert.equal(safeHighlight(null), '');
  assert.equal(safeHighlight(undefined), '');
});
