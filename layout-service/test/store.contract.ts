// Контракт хранилища: один набор тестов для файловой и PostgreSQL-реализаций.
// Сервис работает через интерфейс Store и не знает, что под ним, — значит, обе
// реализации обязаны вести себя одинаково во всех случаях, включая ошибки.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PresetRecord, PresetVersionRecord, Store } from '../src/store.ts';
import type { LayoutPreset } from '../../layout/src/types.ts';

const T0 = '2026-12-07T10:00:00.000Z';
const T1 = '2026-12-07T11:00:00.000Z';

export const presetRec = (id: string, patch: Partial<PresetRecord> = {}): PresetRecord => ({
  id,
  status: 'active',
  currentVersion: 1,
  createdAt: T0,
  updatedAt: T0,
  ...patch,
});

export const versionRec = (presetId: string, version: number, minLine = 0.3): PresetVersionRecord => {
  const document: LayoutPreset = {
    id: presetId,
    name: `Пресет ${presetId}`,
    group: 'Тест',
    parameters: [{ key: 'min-line', value: minLine }],
  };
  return { presetId, version, document, fingerprint: `fp-${presetId}-${version}`, author: 'test', comment: null, createdAt: T0 };
};

const pgCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

export interface ContractOptions {
  skip?: string; // причина пропуска (нет тестовой БД)
}

// makeStore — свежее пустое инициализированное хранилище; тест сам его закрывает.
export function runStoreContract(label: string, makeStore: () => Promise<Store>, options: ContractOptions = {}): void {
  const opts = options.skip ? { skip: options.skip } : {};
  const t = (name: string, fn: (store: Store) => Promise<void>) =>
    test(`${label}: ${name}`, opts, async () => {
      const store = await makeStore();
      try {
        await fn(store);
      } finally {
        await store.close();
      }
    });

  t('пресет ставится один раз: install-if-absent не затирает существующий', async (store) => {
    assert.equal(await store.installPresetIfAbsent(presetRec('A'), versionRec('A', 1)), true);
    assert.equal(await store.installPresetIfAbsent(presetRec('A'), versionRec('A', 1, 9)), false, 'повторная установка игнорируется');
    const v = await store.getPresetVersion('A', 1);
    assert.equal(v?.document.parameters[0].value, 0.3, 'первая версия не перезаписана');
  });

  t('дубль кода пресета — ошибка уникальности', async (store) => {
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    await assert.rejects(() => store.insertPreset(presetRec('A'), versionRec('A', 1)), (e) => pgCode(e) === '23505');
  });

  t('метаданные пресета обновляются: статус и текущая версия', async (store) => {
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    await store.updatePreset('A', { status: 'archived', currentVersion: 2 });
    const rec = await store.getPreset('A');
    assert.equal(rec?.status, 'archived');
    assert.equal(rec?.currentVersion, 2);
    assert.equal(rec?.createdAt, T0, 'время создания не меняется');
    assert.ok(rec && rec.updatedAt >= T0);
    // время правки задаёт сервис — по нему список сортирует недавние изменения
    await store.updatePreset('A', { currentVersion: 3, updatedAt: T1 });
    assert.equal((await store.getPreset('A'))?.updatedAt, T1);
    assert.equal(await store.getPreset('нет'), null);
  });

  t('версии хранятся и читаются от новой к первой', async (store) => {
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    await store.insertPresetVersion(versionRec('A', 2, 0.5));
    await store.insertPresetVersion(versionRec('A', 3, 0.8));
    const list = await store.listPresetVersions('A');
    assert.deepEqual(list.map((v) => v.version), [3, 2, 1]);
    assert.equal((await store.getPresetVersion('A', 2))?.document.parameters[0].value, 0.5);
    assert.equal(await store.getPresetVersion('A', 9), null);
    // JSON туда-обратно: вложенная структура параметров не искажается
    assert.deepEqual(list[2].document, versionRec('A', 1).document);
  });

  t('список пресетов; удаление снимает и версии; использование считается', async (store) => {
    await store.insertPreset(presetRec('B'), versionRec('B', 1));
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    assert.deepEqual((await store.listPresets()).map((p) => p.id).sort(), ['A', 'B']);
    await store.deletePreset('B');
    assert.deepEqual((await store.listPresets()).map((p) => p.id), ['A']);
    assert.deepEqual(await store.listPresetVersions('B'), []);
    assert.deepEqual(await store.presetUsage('A'), { checks: 0, scenarios: 0 });
  });

  t('объект макета: повторная вставка того же содержимого — false', async (store) => {
    const rec = { layoutId: 'a'.repeat(64), fileName: 'logo.pdf', size: 100, uploadedBy: 'C-100', uploadedAt: T0 };
    assert.equal(await store.insertObject(rec), true);
    assert.equal(await store.insertObject({ ...rec, fileName: 'другое.pdf' }), false);
    const saved = await store.getObject(rec.layoutId);
    assert.equal(saved?.fileName, 'logo.pdf', 'метаданные первой загрузки неизменны (Git-метод)');
    assert.equal(saved?.size, 100);
    assert.equal(await store.getObject('b'.repeat(64)), null);
  });

  t('проверки: ключ — тройка (макет, пресет, версия)', async (store) => {
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    await store.insertObject({ layoutId: 'c'.repeat(64), fileName: 'x.pdf', size: 1, uploadedBy: null, uploadedAt: T0 });
    const base = {
      layoutId: 'c'.repeat(64),
      presetId: 'A',
      presetFingerprint: 'fp',
      presetName: 'Пресет A',
      ok: false,
      issues: [{ id: 'fonts-not-curves', severity: 'error' as const, message: 'Шрифты не в кривых: Helvetica', parameter: 'fonts-to-curves' }],
      facts: { ok: true, encrypted: false, pageCount: 1, fonts: [], images: [], colorSpaces: [], spotColorNames: [], hasTransparency: false, hasGradients: false, hasHiddenLayers: false, hasOptionalContent: false, minLineWidthMm: null, minTextHeightMm: null, minFillDensityPct: null, maxInkSumPct: null, minMarginMm: null, warnings: [] },
      checkedAt: T0,
    };
    await store.insertCheck({ ...base, checkId: 'c:A:v1', presetVersion: 1 });
    await store.insertCheck({ ...base, checkId: 'c:A:v2', presetVersion: 2, ok: true, issues: [] });
    assert.equal((await store.getCheck('c'.repeat(64), 'A', 1))?.ok, false);
    assert.equal((await store.getCheck('c'.repeat(64), 'A', 2))?.ok, true);
    assert.equal(await store.getCheck('c'.repeat(64), 'A', 3), null);
    assert.equal(await store.getCheck('d'.repeat(64), 'A', 1), null);
    assert.deepEqual(await store.presetUsage('A'), { checks: 2, scenarios: 0 });
    const again = await store.getCheck('c'.repeat(64), 'A', 1);
    assert.deepEqual(again?.issues, base.issues, 'JSON пункты возвращаются без искажений');
  });

  t('сценарии: вставка, обновление, поиск открытого по корзине', async (store) => {
    const state = (id: string, cartId: string, presetId = 'A') => ({
      id,
      cartId,
      customerId: 'C-100' as string | null,
      iteration: 1 as number,
      status: 'open' as const,
      lines: [{ lineId: 'L1', presetId, layout: { state: 'none' as const } }],
      decisions: [] as never[],
      permit: null as never,
      orderId: null as string | null,
      createdAt: T0,
      updatedAt: T0,
    });
    await store.insertPreset(presetRec('A'), versionRec('A', 1));
    await store.insertScenario({ id: 's1', cartId: 'cart', customerId: 'C-100', status: 'open', state: state('s1', 'cart'), createdAt: T0, updatedAt: T0 });
    await assert.rejects(
      () => store.insertScenario({ id: 's1', cartId: 'cart', customerId: null, status: 'open', state: state('s1', 'cart'), createdAt: T0, updatedAt: T0 }),
      (e) => pgCode(e) === '23505',
    );
    await store.insertScenario({ id: 's2', cartId: 'cart', customerId: 'C-100', status: 'open', state: state('s2', 'cart'), createdAt: T1, updatedAt: T1 });
    const open = await store.findOpenScenarioByCart('cart');
    assert.equal(open?.id, 's2', 'открытый сценарий — последний по времени');
    await store.updateScenario({ id: 's2', cartId: 'cart', customerId: 'C-101', status: 'completed', state: { ...state('s2', 'cart'), status: 'completed', orderId: 'ORD-1', iteration: 3 }, createdAt: T1, updatedAt: T1 });
    assert.equal((await store.findOpenScenarioByCart('cart'))?.id, 's1', 'завершённый больше не находится');
    const done = await store.getScenario('s2');
    assert.equal(done?.status, 'completed');
    assert.equal(done?.customerId, 'C-101');
    assert.equal(done?.state.orderId, 'ORD-1');
    assert.equal(done?.state.iteration, 3);
    assert.equal(await store.getScenario('s3'), null);
    assert.deepEqual(await store.presetUsage('A'), { checks: 0, scenarios: 2 });
    await assert.rejects(() => store.updateScenario({ id: 's3', cartId: 'c', customerId: null, status: 'open', state: state('s3', 'c'), createdAt: T0, updatedAt: T0 }));
  });

  t('настройки: отсутствующая — null, запись обновляется', async (store) => {
    assert.equal(await store.getSetting('revision-terms'), null);
    await store.putSetting('revision-terms', { version: 1, text: 'Текст условий' }, T0);
    await store.putSetting('revision-terms', { version: 2, text: 'Новый текст' }, T1);
    const rec = await store.getSetting<{ version: number; text: string }>('revision-terms');
    assert.deepEqual(rec?.value, { version: 2, text: 'Новый текст' });
    assert.equal(rec?.updatedAt, T1);
  });
}
