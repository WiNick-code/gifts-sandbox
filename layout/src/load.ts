// Загрузка справочника техтребований с диска (только Node). Ядро проверки от файловой
// системы не зависит — этот же справочник бэкенд кладёт в БД (там он будет редактируемым
// на следующем этапе), а сборка демо-страниц встраивает в HTML.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LayoutSpec, SpecsCatalog } from './types.ts';

// Минимальная проверка формы: битый справочник не должен молча работать.
export function validateSpecs(catalog: SpecsCatalog): void {
  if (!catalog || !Array.isArray(catalog.technologies) || !catalog.common) {
    throw new Error('Справочник техтребований повреждён: нет common или technologies');
  }
  const ids = new Set<string>();
  const methods = new Set<string>();
  for (const t of catalog.technologies) {
    if (!t.id || !t.name) throw new Error('Технология без id или имени');
    if (ids.has(t.id)) throw new Error(`Дубликат id технологии: ${t.id}`);
    ids.add(t.id);
    if (!Array.isArray(t.requirements?.colorModels) || !t.requirements.colorModels.length) {
      throw new Error(`Технология ${t.id}: requirements.colorModels обязателен`);
    }
    if (!Array.isArray(t.notes)) throw new Error(`Технология ${t.id}: notes должен быть массивом`);
    if (t.prototypeMethod) {
      if (methods.has(t.prototypeMethod)) {
        throw new Error(`Метод прототипа ${t.prototypeMethod} назначен двум технологиям`);
      }
      methods.add(t.prototypeMethod);
    }
  }
  const expected = ['silk', 'laser', 'dtf', 'embroidery'];
  for (const m of expected) {
    if (!methods.has(m)) throw new Error(`Методу прототипа ${m} не назначена технология нанесения`);
  }
}

export function loadSpecs(root: string): SpecsCatalog {
  const catalog = JSON.parse(readFileSync(join(root, 'seed/layout-specs.json'), 'utf8')) as SpecsCatalog;
  validateSpecs(catalog);
  return catalog;
}
