// Загрузка предустановленных пресетов с диска (только Node). Ядро проверки от файловой
// системы не зависит — пресеты сервис модуля кладёт в свою БД (автосев недостающих
// при старте), оттуда их читают корзина и кабинет, а сборка страниц встраивает в HTML
// для демо-режима без сервиса.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LayoutPreset } from './types.ts';
import { validatePreset } from './preset.ts';
import { PROTOTYPE_METHODS } from './preset.ts';

export interface PresetsSeed {
  presets: LayoutPreset[];
}

// Минимальная проверка формы: битый сид не должен молча работать.
export function validateSeed(seed: PresetsSeed): void {
  if (!seed || !Array.isArray(seed.presets) || !seed.presets.length) {
    throw new Error('Сид пресетов повреждён: нет presets');
  }
  const ids = new Set<string>();
  const methods = new Set<string>();
  for (const p of seed.presets) {
    const errors = validatePreset(p);
    if (errors.length) {
      throw new Error(`Пресет ${String(p?.id)} не проходит валидацию: ${errors.map((e) => `${e.field}: ${e.message}`).join('; ')}`);
    }
    if (ids.has(p.id)) throw new Error(`Дубликат id пресета: ${p.id}`);
    ids.add(p.id);
    if (p.prototypeMethod) {
      if (methods.has(p.prototypeMethod)) {
        throw new Error(`Метод калькулятора ${p.prototypeMethod} назначен двум пресетам`);
      }
      methods.add(p.prototypeMethod);
    }
  }
  for (const m of PROTOTYPE_METHODS) {
    if (!methods.has(m)) throw new Error(`Методу калькулятора ${m} не назначен пресет`);
  }
}

export function loadPresets(root: string): PresetsSeed {
  const seed = JSON.parse(readFileSync(join(root, 'seed/layout-presets.json'), 'utf8')) as PresetsSeed;
  validateSeed(seed);
  return seed;
}
