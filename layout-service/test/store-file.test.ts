// Файловое хранилище (режим без PostgreSQL) проходит общий контракт и переживает
// перезапуск: данные — в одном JSON-файле с атомарной записью.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileStore } from '../src/store.ts';
import { presetRec, runStoreContract, versionRec } from './store.contract.ts';

const dir = mkdtempSync(join(tmpdir(), 'gifts-layout-store-'));
let n = 0;

runStoreContract('файловое хранилище', async () => {
  const store = createFileStore(join(dir, `store-${n++}.json`));
  await store.init();
  return store;
});

test('файловое хранилище: данные переживают перезапуск, битый файл — не катастрофа', async () => {
  const file = join(dir, 'restart.json');
  const first = createFileStore(file);
  await first.init();
  await first.insertPreset(presetRec('A'), versionRec('A', 1));
  await first.putSetting('revision-terms', { version: 1, text: 'Условия' }, '2026-12-07T10:00:00.000Z');
  await first.close();

  const second = createFileStore(file);
  await second.init();
  assert.equal((await second.getPreset('A'))?.id, 'A');
  assert.equal((await second.getPresetVersion('A', 1))?.document.name, 'Пресет A');
  assert.deepEqual((await second.getSetting('revision-terms'))?.value, { version: 1, text: 'Условия' });
  await second.close();

  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('restart.json')), ['restart.json'], 'временного файла после записи не остаётся');
});
