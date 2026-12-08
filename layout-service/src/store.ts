// Хранилище модуля: интерфейс и файловая реализация (без PostgreSQL — локальный запуск
// и тесты). PostgreSQL-реализация — store-pg.ts; обе проходят один контракт тестов
// (test/store.contract.ts), поэтому сервис не знает, какая из них под ним.
//
// Что здесь хранится: пресеты и их версии, объекты макетов (метаданные; байты —
// в контентно-адресуемом хранилище objects.ts), проверки-отчёты, сценарии корзин
// и настройки (условия доработки макета).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { LayoutFacts, LayoutIssue, LayoutPreset, PresetStatus } from '../../layout/src/types.ts';
import type { Scenario } from '../../layout/src/scenario.ts';

export interface PresetRecord {
  id: string;
  status: PresetStatus;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface PresetVersionRecord {
  presetId: string;
  version: number;
  document: LayoutPreset;
  fingerprint: string;
  author: string | null;
  comment: string | null;
  createdAt: string;
}

export interface ObjectRecord {
  layoutId: string; // SHA-256 содержимого
  fileName: string;
  size: number;
  uploadedBy: string | null;
  uploadedAt: string;
}

export interface CheckRecord {
  checkId: string;
  layoutId: string;
  presetId: string;
  presetVersion: number;
  presetFingerprint: string;
  presetName: string;
  ok: boolean;
  issues: LayoutIssue[];
  facts: LayoutFacts;
  checkedAt: string;
}

export interface ScenarioRecord {
  id: string;
  cartId: string;
  customerId: string | null;
  status: Scenario['status'];
  state: Scenario; // весь автомат состояния — одним документом
  createdAt: string;
  updatedAt: string;
}

export interface SettingRecord<T> {
  value: T;
  updatedAt: string;
}

export interface PresetUsage {
  checks: number;
  scenarios: number;
}

export interface Store {
  readonly kind: 'postgres' | 'file';
  init(): Promise<void>;
  close(): Promise<void>;

  // ---- пресеты ----
  listPresets(): Promise<PresetRecord[]>;
  getPreset(id: string): Promise<PresetRecord | null>;
  // Предустановленный пресет ставится, только если его ещё нет: true — установлен.
  installPresetIfAbsent(record: PresetRecord, version: PresetVersionRecord): Promise<boolean>;
  insertPreset(record: PresetRecord, version: PresetVersionRecord): Promise<void>;
  // updatedAt — время правки; без него хранилище ставит своё.
  updatePreset(id: string, patch: { status?: PresetStatus; currentVersion?: number; updatedAt?: string }): Promise<void>;
  deletePreset(id: string): Promise<void>;
  presetUsage(id: string): Promise<PresetUsage>;
  insertPresetVersion(version: PresetVersionRecord): Promise<void>;
  listPresetVersions(presetId: string): Promise<PresetVersionRecord[]>;
  getPresetVersion(presetId: string, version: number): Promise<PresetVersionRecord | null>;

  // ---- объекты макетов и проверки ----
  // false — объект уже был (повторная загрузка того же файла, дедупликация).
  insertObject(record: ObjectRecord): Promise<boolean>;
  getObject(layoutId: string): Promise<ObjectRecord | null>;
  insertCheck(record: CheckRecord): Promise<void>;
  getCheck(layoutId: string, presetId: string, presetVersion: number): Promise<CheckRecord | null>;

  // ---- сценарии корзин ----
  insertScenario(record: ScenarioRecord): Promise<void>;
  updateScenario(record: ScenarioRecord): Promise<void>;
  getScenario(id: string): Promise<ScenarioRecord | null>;
  findOpenScenarioByCart(cartId: string): Promise<ScenarioRecord | null>;

  // ---- настройки ----
  getSetting<T>(key: string): Promise<SettingRecord<T> | null>;
  putSetting<T>(key: string, value: T, updatedAt: string): Promise<void>;
}

interface FileData {
  presets: PresetRecord[];
  versions: PresetVersionRecord[];
  objects: ObjectRecord[];
  checks: CheckRecord[];
  scenarios: ScenarioRecord[];
  settings: Record<string, SettingRecord<unknown>>;
}

const emptyData = (): FileData => ({ presets: [], versions: [], objects: [], checks: [], scenarios: [], settings: {} });

export function createFileStore(filePath: string): Store {
  let data: FileData = emptyData();
  // Записи сериализуются в очередь: два одновременных изменения не должны перезаписать
  // друг друга во временном файле. Снимок JSON делается синхронно — до первого await.
  let queue: Promise<void> = Promise.resolve();
  const persist = (): Promise<void> => {
    const json = JSON.stringify(data);
    queue = queue.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, json);
      await rename(tmp, filePath);
    });
    return queue;
  };

  const versionOf = (presetId: string, version: number): PresetVersionRecord | null =>
    data.versions.find((v) => v.presetId === presetId && v.version === version) ?? null;

  return {
    kind: 'file',

    async init() {
      try {
        const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<FileData>;
        data = { ...emptyData(), ...parsed };
      } catch {
        data = emptyData(); // файла ещё нет — начинаем с пустого хранилища
      }
    },

    async close() {
      await queue;
    },

    async listPresets() {
      return structuredClone(data.presets);
    },

    async getPreset(id) {
      return structuredClone(data.presets.find((p) => p.id === id) ?? null);
    },

    async installPresetIfAbsent(record, version) {
      if (data.presets.some((p) => p.id === record.id)) return false;
      data.presets.push(structuredClone(record));
      data.versions.push(structuredClone(version));
      await persist();
      return true;
    },

    async insertPreset(record, version) {
      if (data.presets.some((p) => p.id === record.id)) {
        throw Object.assign(new Error(`Пресет ${record.id} уже есть`), { code: '23505' });
      }
      data.presets.push(structuredClone(record));
      data.versions.push(structuredClone(version));
      await persist();
    },

    async updatePreset(id, patch) {
      const rec = data.presets.find((p) => p.id === id);
      if (rec) Object.assign(rec, patch, { updatedAt: patch.updatedAt ?? new Date().toISOString() });
      await persist();
    },

    async deletePreset(id) {
      data.presets = data.presets.filter((p) => p.id !== id);
      data.versions = data.versions.filter((v) => v.presetId !== id);
      await persist();
    },

    async presetUsage(id) {
      return {
        checks: data.checks.filter((c) => c.presetId === id).length,
        scenarios: data.scenarios.filter((s) => s.state.lines.some((l) => l.presetId === id)).length,
      };
    },

    async insertPresetVersion(version) {
      data.versions.push(structuredClone(version));
      await persist();
    },

    async listPresetVersions(presetId) {
      // как и в PostgreSQL: от новой версии к первой
      return structuredClone(
        data.versions.filter((v) => v.presetId === presetId).sort((a, b) => b.version - a.version),
      );
    },

    async getPresetVersion(presetId, version) {
      return structuredClone(versionOf(presetId, version));
    },

    async insertObject(record) {
      if (data.objects.some((o) => o.layoutId === record.layoutId)) return false;
      data.objects.push(structuredClone(record));
      await persist();
      return true;
    },

    async getObject(layoutId) {
      return structuredClone(data.objects.find((o) => o.layoutId === layoutId) ?? null);
    },

    async insertCheck(record) {
      data.checks.push(structuredClone(record));
      await persist();
    },

    async getCheck(layoutId, presetId, presetVersion) {
      return structuredClone(
        data.checks.find((c) => c.layoutId === layoutId && c.presetId === presetId && c.presetVersion === presetVersion) ?? null,
      );
    },

    async insertScenario(record) {
      if (data.scenarios.some((s) => s.id === record.id)) {
        throw Object.assign(new Error(`Сценарий ${record.id} уже есть`), { code: '23505' });
      }
      data.scenarios.push(structuredClone(record));
      await persist();
    },

    async updateScenario(record) {
      const idx = data.scenarios.findIndex((s) => s.id === record.id);
      if (idx < 0) throw new Error(`Сценарий ${record.id} не найден`);
      data.scenarios[idx] = structuredClone(record);
      await persist();
    },

    async getScenario(id) {
      return structuredClone(data.scenarios.find((s) => s.id === id) ?? null);
    },

    async findOpenScenarioByCart(cartId) {
      const open = data.scenarios.filter((s) => s.cartId === cartId && s.status === 'open');
      return structuredClone(open[open.length - 1] ?? null);
    },

    async getSetting<T>(key: string): Promise<SettingRecord<T> | null> {
      return structuredClone(data.settings[key] ?? null) as SettingRecord<T> | null;
    },

    async putSetting(key, value, updatedAt) {
      data.settings[key] = { value: structuredClone(value), updatedAt };
      await persist();
    },
  };
}
