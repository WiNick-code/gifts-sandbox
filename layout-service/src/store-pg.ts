// Хранилище модуля в PostgreSQL: та же контрактная поверхность, что у файлового
// хранилища (store.ts). Схема — sql/schema.sql (исполняется при старте, идемпотентна).
// Все запросы параметризованы; JSON уходит как jsonb.

import { readFileSync } from 'node:fs';
import pg from 'pg';
import type {
  CheckRecord,
  ObjectRecord,
  PresetRecord,
  PresetUsage,
  PresetVersionRecord,
  ScenarioRecord,
  SettingRecord,
  Store,
} from './store.ts';
import type { LayoutFacts, LayoutIssue, LayoutPreset, PresetStatus } from '../../layout/src/types.ts';
import type { Scenario } from '../../layout/src/scenario.ts';

// Метка времени из pg приходит объектом Date — приводим к ISO-строке, как у файлового.
const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

interface PresetRow {
  id: string;
  status: PresetStatus;
  current_version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface VersionRow {
  preset_id: string;
  version: number;
  document: LayoutPreset;
  fingerprint: string;
  author: string | null;
  comment: string | null;
  created_at: Date | string;
}

const toPreset = (r: PresetRow): PresetRecord => ({
  id: r.id,
  status: r.status,
  currentVersion: Number(r.current_version),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const toVersion = (r: VersionRow): PresetVersionRecord => ({
  presetId: r.preset_id,
  version: Number(r.version),
  document: r.document,
  fingerprint: r.fingerprint,
  author: r.author,
  comment: r.comment,
  createdAt: iso(r.created_at),
});

// Ошибка «нарушение внешнего ключа / уникальности»: пресет удалить нельзя, пока на него
// ссылаются проверки; дубль кода пресета — тоже.
const isPgCode = (e: unknown, code: string): boolean => (e as { code?: string } | null)?.code === code;

const SCHEMA_SQL = readFileSync(new URL('../sql/schema.sql', import.meta.url), 'utf8');

// Схему исполняем по инструкции: комментарии убираем построчно (они могут предшествовать
// первой инструкции, поэтому «отрезать всё до первого ;» недостаточно).
const schemaStatements = (): string[] =>
  SCHEMA_SQL.split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

// reset — только для тестов: сносит схему целиком, следующая init() создаёт её заново.
export function createPgStore(connectionString: string): Store & { reset(): Promise<void> } {
  // Адрес базы приходит окружением — проверяем его один раз, при создании хранилища:
  // только postgres:// или postgresql://. Все запросы ниже — параметризованные.
  const parsed = new URL(connectionString);
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL: только postgres(postgresql)://, получилось — ' + parsed.protocol);
  }
  // search_path — на подключении: таблички живут в схеме layout_module.
  const pool = new pg.Pool({ connectionString, options: '-c search_path=layout_module', max: 8 });
  pool.on('error', (e) => console.error('PostgreSQL: ошибка соединения в пуле', e.message));

  const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await pool.query(text, values)).rows as T[];

  const checkRow = (r: {
    layout_id: string;
    preset_id: string;
    preset_version: number;
    preset_fingerprint: string;
    preset_name: string;
    ok: boolean;
    issues: LayoutIssue[];
    facts: LayoutFacts;
    checked_at: Date | string;
  }): CheckRecord => ({
    checkId: checkIdOf(r.layout_id, r.preset_id, Number(r.preset_version)),
    layoutId: r.layout_id,
    presetId: r.preset_id,
    presetVersion: Number(r.preset_version),
    presetFingerprint: r.preset_fingerprint,
    presetName: r.preset_name,
    ok: r.ok,
    issues: r.issues,
    facts: r.facts,
    checkedAt: iso(r.checked_at),
  });

  type CheckRow = Parameters<typeof checkRow>[0];
  type ScenarioRow = Parameters<typeof scenarioRow>[0];
  type ObjectRow = Parameters<typeof objectRow>[0];

  const scenarioRow = (r: {
    id: string;
    cart_id: string;
    customer_id: string | null;
    status: Scenario['status'];
    state: Scenario;
    created_at: Date | string;
    updated_at: Date | string;
  }): ScenarioRecord => ({
    id: r.id,
    cartId: r.cart_id,
    customerId: r.customer_id,
    status: r.status,
    state: r.state,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  });

  const objectRow = (r: {
    layout_id: string;
    file_name: string;
    size: number;
    uploaded_by: string | null;
    uploaded_at: Date | string;
  }): ObjectRecord => ({
    layoutId: r.layout_id,
    fileName: r.file_name,
    size: Number(r.size),
    uploadedBy: r.uploaded_by,
    uploadedAt: iso(r.uploaded_at),
  });

  return {
    kind: 'postgres',

    async reset() {
      await pool.query('DROP SCHEMA IF EXISTS layout_module CASCADE');
    },

    async init() {
      const client = await pool.connect();
      try {
        // CREATE SCHEMA и SET search_path — на одной сессии, по порядку.
        for (const stmt of schemaStatements()) {
          await client.query(stmt);
        }
      } finally {
        client.release();
      }
    },

    async close() {
      await pool.end();
    },

    async listPresets() {
      return (await q<PresetRow>('SELECT id, status, current_version, created_at, updated_at FROM presets ORDER BY id')).map(toPreset);
    },

    async getPreset(id) {
      const rows = await q<PresetRow>('SELECT id, status, current_version, created_at, updated_at FROM presets WHERE id = $1', [id]);
      return rows[0] ? toPreset(rows[0]) : null;
    },

    async installPresetIfAbsent(record, version) {
      // Одна инструкция: версия вставляется только если вставился сам пресет.
      const res = await pool.query(
        `WITH ins AS (
           INSERT INTO presets (id, status, current_version) VALUES ($1, $2, 1)
           ON CONFLICT (id) DO NOTHING RETURNING id
         )
         INSERT INTO preset_versions (preset_id, version, document, fingerprint, author, comment, created_at)
         SELECT id, $3, $4::jsonb, $5, $6, $7, $8 FROM ins`,
        [
          record.id,
          record.status,
          version.version,
          JSON.stringify(version.document),
          version.fingerprint,
          version.author,
          version.comment,
          version.createdAt,
        ],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async insertPreset(record, version) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'INSERT INTO presets (id, status, current_version, created_at, updated_at) VALUES ($1, $2, 1, $3, $3)',
          [record.id, record.status, record.createdAt],
        );
        await client.query(
          'INSERT INTO preset_versions (preset_id, version, document, fingerprint, author, comment, created_at) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)',
          [
            version.presetId,
            version.version,
            JSON.stringify(version.document),
            version.fingerprint,
            version.author,
            version.comment,
            version.createdAt,
          ],
        );
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },

    async updatePreset(id, patch) {
      await pool.query(
        `UPDATE presets SET
           status = COALESCE($2, status),
           current_version = COALESCE($3, current_version),
           updated_at = COALESCE($4, now())
         WHERE id = $1`,
        [id, patch.status ?? null, patch.currentVersion ?? null, patch.updatedAt ?? null],
      );
    },

    async deletePreset(id) {
      await pool.query('DELETE FROM presets WHERE id = $1', [id]);
    },

    async presetUsage(id): Promise<PresetUsage> {
      const [c, s] = await Promise.all([
        q<{ n: string }>('SELECT count(*) AS n FROM checks WHERE preset_id = $1', [id]),
        q<{ n: string }>(
          `SELECT count(*) AS n FROM scenarios WHERE EXISTS (
             SELECT 1 FROM jsonb_array_elements(state->'lines') AS line WHERE line->>'presetId' = $1)`,
          [id],
        ),
      ]);
      return { checks: Number(c[0].n), scenarios: Number(s[0].n) };
    },

    async insertPresetVersion(version) {
      await pool.query(
        'INSERT INTO preset_versions (preset_id, version, document, fingerprint, author, comment, created_at) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)',
        [
          version.presetId,
          version.version,
          JSON.stringify(version.document),
          version.fingerprint,
          version.author,
          version.comment,
          version.createdAt,
        ],
      );
    },

    async listPresetVersions(presetId) {
      return (
        await q<VersionRow>(
          'SELECT preset_id, version, document, fingerprint, author, comment, created_at FROM preset_versions WHERE preset_id = $1 ORDER BY version DESC',
          [presetId],
        )
      ).map(toVersion);
    },

    async getPresetVersion(presetId, version) {
      const rows = await q<VersionRow>(
        'SELECT preset_id, version, document, fingerprint, author, comment, created_at FROM preset_versions WHERE preset_id = $1 AND version = $2',
        [presetId, version],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async insertObject(record) {
      const res = await pool.query(
        'INSERT INTO objects (layout_id, file_name, size, uploaded_by, uploaded_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (layout_id) DO NOTHING',
        [record.layoutId, record.fileName, record.size, record.uploadedBy, record.uploadedAt],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async getObject(layoutId) {
      const rows = await q<ObjectRow>('SELECT layout_id, file_name, size, uploaded_by, uploaded_at FROM objects WHERE layout_id = $1', [layoutId]);
      return rows[0] ? objectRow(rows[0]) : null;
    },

    async insertCheck(record) {
      await pool.query(
        `INSERT INTO checks (layout_id, preset_id, preset_version, preset_fingerprint, preset_name, ok, issues, facts, checked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
        [
          record.layoutId,
          record.presetId,
          record.presetVersion,
          record.presetFingerprint,
          record.presetName,
          record.ok,
          JSON.stringify(record.issues),
          JSON.stringify(record.facts),
          record.checkedAt,
        ],
      );
    },

    async getCheck(layoutId, presetId, presetVersion) {
      const rows = await q<CheckRow>(
        `SELECT layout_id, preset_id, preset_version, preset_fingerprint, preset_name, ok, issues, facts, checked_at
         FROM checks WHERE layout_id = $1 AND preset_id = $2 AND preset_version = $3`,
        [layoutId, presetId, presetVersion],
      );
      return rows[0] ? checkRow(rows[0]) : null;
    },

    async insertScenario(record) {
      await pool.query(
        'INSERT INTO scenarios (id, cart_id, customer_id, status, state, created_at, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)',
        [
          record.id,
          record.cartId,
          record.customerId,
          record.status,
          JSON.stringify(record.state),
          record.createdAt,
          record.updatedAt,
        ],
      );
    },

    async updateScenario(record) {
      const res = await pool.query(
        'UPDATE scenarios SET cart_id = $2, customer_id = $3, status = $4, state = $5::jsonb, updated_at = $6 WHERE id = $1',
        [
          record.id,
          record.cartId,
          record.customerId,
          record.status,
          JSON.stringify(record.state),
          record.updatedAt,
        ],
      );
      if ((res.rowCount ?? 0) === 0) throw new Error(`Сценарий ${record.id} не найден`);
    },

    async getScenario(id) {
      const rows = await q<ScenarioRow>('SELECT id, cart_id, customer_id, status, state, created_at, updated_at FROM scenarios WHERE id = $1', [id]);
      return rows[0] ? scenarioRow(rows[0]) : null;
    },

    async findOpenScenarioByCart(cartId) {
      const rows = await q<ScenarioRow>(
        `SELECT id, cart_id, customer_id, status, state, created_at, updated_at FROM scenarios
         WHERE cart_id = $1 AND status = 'open' ORDER BY created_at DESC LIMIT 1`,
        [cartId],
      );
      return rows[0] ? scenarioRow(rows[0]) : null;
    },

    async getSetting<T>(key: string): Promise<SettingRecord<T> | null> {
      const rows = await q<{ value: T; updated_at: Date | string }>('SELECT value, updated_at FROM settings WHERE key = $1', [key]);      return rows[0] ? { value: rows[0].value, updatedAt: iso(rows[0].updated_at) } : null;
    },

    async putSetting<T>(key: string, value: T, updatedAt: string): Promise<void> {
      await pool.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = $3`,
        [key, JSON.stringify(value), updatedAt],
      );
    },
  };
}

// checkId детерминирован: тот же макет + та же версия пресета = тот же идентификатор отчёта.
export function checkIdOf(layoutId: string, presetId: string, presetVersion: number): string {
  return `${layoutId.slice(0, 16)}:${presetId}:v${presetVersion}`;
}

export const isUniqueOrForeignKeyViolation = (e: unknown): boolean => isPgCode(e, '23505') || isPgCode(e, '23503');
