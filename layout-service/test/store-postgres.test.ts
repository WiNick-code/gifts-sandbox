// PostgreSQL-хранилище проходит тот же контракт, что и файловое. Для запуска нужен
// настоящий PostgreSQL: задайте LAYOUT_TEST_DATABASE_URL (например, из docker-compose
// или любого локального стенда) — без него тесты пропускаются с явной причиной,
// чтобы «не запускалось» никогда не выглядело как «прошло».

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Store } from '../src/store.ts';
import { presetRec, runStoreContract, versionRec } from './store.contract.ts';

const url = process.env.LAYOUT_TEST_DATABASE_URL;
const skip = url ? undefined : 'задайте LAYOUT_TEST_DATABASE_URL — PostgreSQL для интеграционных тестов';

type PgStore = Store & { reset(): Promise<void> };

const fresh = async (): Promise<PgStore> => {
  const { createPgStore } = await import('../src/store-pg.ts');
  const store = createPgStore(url as string);
  await store.reset(); // каждый тест начинается с пустой схемы
  await store.init();
  return store;
};

runStoreContract('PostgreSQL', fresh, { skip });

test('PostgreSQL: схема создаётся идемпотентно, данные живут в схеме layout_module', { skip }, async () => {
  const store = await fresh();
  try {
    await store.init(); // повторный старт сервиса — не ошибка
    await store.init();
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    // второе подключение (новый пул) видит те же данные — это настоящая база, не память
    const { createPgStore } = await import('../src/store-pg.ts');
    const other: PgStore = createPgStore(url as string);
    await other.init();
    try {
      assert.equal((await other.getPreset('A'))?.id, 'A');
      assert.equal((await other.getPresetVersion('A', 1))?.document.group, 'Тест');
    } finally {
      await other.close();
    }
  } finally {
    await store.reset();
    await store.close();
  }
});
