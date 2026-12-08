// Сценарии использования модуля: администрирование пресетов (с версиями), проверка
// макетов, сценарии корзин, условия доработки. Слой между HTTP (server.ts) и
// хранилищем (store.ts): здесь нет ни маршрутов, ни SQL — только правила, поэтому
// всё проверяется тестами без сервера и базы.

import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { inflateSync } from 'node:zlib';
import { PARAMS, PARAMS_BY_KEY, PARAM_MODE_LABELS, type ParamDef } from '../../layout/src/params.ts';
import { describeParameter, diffParameters, presetFingerprint, validatePreset } from '../../layout/src/preset.ts';
import { analyzePdf, checkLayout as runCheck } from '../../layout/src/index.ts';
import { loadPresets } from '../../layout/src/load.ts';
import { hashString } from '../../layout/src/issues.ts';
import * as scenario from '../../layout/src/scenario.ts';
import { createObjectStore, layoutIdOf } from './objects.ts';
import type { CheckRecord, PresetRecord, PresetVersionRecord, ScenarioRecord, Store } from './store.ts';
import type { LayoutIssue, LayoutPreset, PresetParameter, PresetStatus } from '../../layout/src/types.ts';

export const MAX_PDF_BYTES = 25 * 1024 * 1024; // как требует сайт: макет до 25 МБ
const TERMS_KEY = 'revision-terms';
const HEX64 = /^[0-9a-f]{64}$/;

// Отчёт детерминирован тройкой (содержимое макета, пресет, версия пресета).
export const checkIdOf = (layoutId: string, presetId: string, version: number): string =>
  `${layoutId.slice(0, 16)}:${presetId}:v${version}`;

// Условия доработки макета — данные, а не код: администратор меняет их в админке,
// каждая правка — новая версия, согласие клиента привязано к версии. Текст ниже —
// стартовый черновик прототипа; боевые формулировки задаёт бизнес.
export const DEFAULT_REVISION_TERMS = [
  '1. Заказ оформляется с макетом в том виде, в каком он загружен, вместе с отчётом автоматической проверки.',
  '2. Доработку выполняют дизайнеры поставщика: устраняют перечисленные несоответствия техническим требованиям, сохраняя идею и композицию макета.',
  '3. Срок и стоимость доработки зависят от объёма правок — менеджер сообщит их после оценки макета; в производство заказ уходит после согласования.',
  '4. Исправленный макет направляется вам на утверждение; без утверждения макет в работу не передаётся.',
].join('\n');

export class ServiceError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface LayoutServiceOptions {
  store: Store;
  objectsDir: string;
  seedRoot: string; // корень репозитория: seed/layout-presets.json
  now?: () => string;
}

// ---- виды для API ----

export interface PresetView {
  id: string;
  status: PresetStatus;
  version: number;
  preset: LayoutPreset;
  fingerprint: string;
  summary: string[]; // требования одной строкой на параметр — для карточки технологии на сайте
  manualCount: number; // сколько пунктов смотрит технолог
  createdAt: string;
  updatedAt: string;
}

export interface PresetListItem {
  id: string;
  name: string;
  group: string;
  codes: string;
  prototypeMethod: string | null;
  status: PresetStatus;
  version: number;
  parametersCount: number;
  parameters: PresetParameter[]; // для сводки требований в списке админки
  updatedAt: string;
}

export interface ParameterDefView {
  key: string;
  title: string;
  short: string;
  kind: ParamDef['kind'];
  mode: ParamDef['mode'];
  modeLabel: string;
  unit: string | null;
  direction: 'min' | 'max' | null;
  min: number | null;
  max: number | null;
  options: Array<{ value: string; label: string }>;
  severities: string[];
  defaultSeverity: string;
  defaultValue: unknown;
  common: boolean;
  hint: string;
  issueIds: string[];
}

export interface ReportView {
  checkId: string;
  layoutId: string;
  presetId: string;
  presetName: string;
  presetVersion: number;
  presetFingerprint: string;
  checkedAt: string;
  ok: boolean;
  issues: LayoutIssue[];
  counts: { error: number; warning: number; manual: number };
}

export interface LineView {
  lineId: string;
  presetId: string;
  presetName: string;
  layout: scenario.LineLayout;
  stale: boolean; // пресет изменили после проверки — отчёт устарел
}

export interface VerdictView {
  blocked: boolean;
  iteration: number;
  options: string[];
  attached: number;
  detached: number;
  failing: Array<{
    lineId: string;
    presetId: string;
    presetName: string;
    layoutId: string;
    fileName: string;
    issues: LayoutIssue[];
    errors: number; // сколько из issues — несоответствия
  }>;
}

export interface ScenarioView {
  id: string;
  cartId: string;
  customerId: string | null;
  iteration: number;
  status: scenario.ScenarioStatus;
  orderId: string | null;
  lines: LineView[];
  decisions: scenario.DecisionRecord[];
  permit: { token: string; mode: scenario.PermitMode; issuedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImprintView {
  lineId: string;
  presetId: string;
  presetName: string;
  layoutId: string;
  fileName: string;
  source: scenario.LayoutSource;
  needsRevision: boolean;
  report: ReportView;
}

export interface RevisionTermsView {
  version: number;
  text: string;
  fingerprint: string;
  updatedAt: string | null;
}

interface TermsValue {
  version: number;
  text: string;
  fingerprint: string;
}

interface PresetInfo {
  name: string;
  version: number;
}

// Ошибки автомата сценария → HTTP-коды; код ошибки сохраняется — по нему действует фронт.
const STATUS_BY_CODE: Record<string, number> = {
  'scenario-not-found': 404,
  'line-not-found': 404,
  'nothing-failing': 409,
  'terms-mismatch': 409,
  'permit-invalid': 409,
  'scenario-completed': 409,
};

const invalid = (message: string, details?: unknown): ServiceError => new ServiceError(422, 'validation', message, details);

const sortByName = <T extends { name: string; group: string }>(a: T, b: T): number =>
  a.group.localeCompare(b.group, 'ru') || a.name.localeCompare(b.name, 'ru');

export function createLayoutService(options: LayoutServiceOptions) {
  const { store } = options;
  const objects = createObjectStore(options.objectsDir);
  const now = options.now ?? (() => new Date().toISOString());

  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof scenario.ScenarioError) {
        throw new ServiceError(STATUS_BY_CODE[e.code] ?? 409, e.code, e.message);
      }
      throw e;
    }
  };

  // ---- пресеты ----

  async function currentVersion(presetId: string, record?: PresetRecord | null): Promise<PresetVersionRecord> {
    const rec = record === undefined ? await store.getPreset(presetId) : record;
    if (!rec) throw new ServiceError(404, 'preset-not-found', `Пресет ${presetId} не найден`);
    const version = await store.getPresetVersion(presetId, rec.currentVersion);
    if (!version) throw new ServiceError(500, 'store-corrupted', `У пресета ${presetId} нет версии ${rec.currentVersion}`);
    return version;
  }

  async function viewOf(presetId: string): Promise<PresetView> {
    const rec = await store.getPreset(presetId);
    if (!rec) throw new ServiceError(404, 'preset-not-found', `Пресет ${presetId} не найден`);
    const version = await currentVersion(presetId, rec);
    return {
      id: presetId,
      status: rec.status,
      version: version.version,
      preset: version.document,
      fingerprint: version.fingerprint,
      summary: version.document.parameters.filter((p) => p.key !== 'manual-note').map((p) => describeParameter(p)),
      manualCount: version.document.parameters.filter((p) => PARAMS_BY_KEY.get(p.key)?.mode === 'manual').length,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  // Метод калькулятора прототипа должен быть уникален среди активных пресетов:
  // корзина находит пресет по методу нанесения.
  async function assertMethodFree(document: LayoutPreset, exceptId: string | null): Promise<void> {
    if (!document.prototypeMethod) return;
    for (const rec of await store.listPresets()) {
      if (rec.id === exceptId || rec.status !== 'active') continue;
      const other = await currentVersion(rec.id, rec);
      if (other.document.prototypeMethod === document.prototypeMethod) {
        throw invalid(`Метод «${document.prototypeMethod}» уже назначен пресету «${other.document.name}»`, {
          errors: [{ field: 'prototypeMethod', message: 'Метод калькулятора уже занят другим активным пресетом' }],
        });
      }
    }
  }

  function validated(input: unknown): LayoutPreset {
    const errors = validatePreset(input);
    if (errors.length) throw invalid('Пресет не прошёл проверку', { errors });
    return input as LayoutPreset;
  }

  async function listPresets(status: PresetStatus | 'all' = 'all'): Promise<PresetListItem[]> {
    const records = await store.listPresets();
    const items = await Promise.all(
      records
        .filter((r) => status === 'all' || r.status === status)
        .map(async (rec): Promise<PresetListItem> => {
          const v = await currentVersion(rec.id, rec);
          return {
            id: rec.id,
            name: v.document.name,
            group: v.document.group,
            codes: v.document.codes ?? '',
            prototypeMethod: v.document.prototypeMethod ?? null,
            status: rec.status,
            version: v.version,
            parametersCount: v.document.parameters.length,
            parameters: v.document.parameters,
            updatedAt: rec.updatedAt,
          };
        }),
    );
    return items.sort(sortByName);
  }

  // Каталог для корзины и кабинета сайта: активные пресеты с параметрами и готовой
  // сводкой требований (summary — те же формулировки, что видит админка).
  async function catalog(): Promise<{ presets: PresetView[]; source: Store['kind'] }> {
    const records = (await store.listPresets()).filter((r) => r.status === 'active');
    const presets = await Promise.all(
      records.map(async (rec): Promise<PresetView> => {
        const v = await currentVersion(rec.id, rec);
        return {
          id: rec.id,
          status: rec.status,
          version: v.version,
          preset: v.document,
          fingerprint: v.fingerprint,
          summary: v.document.parameters.filter((p) => p.key !== 'manual-note').map((p) => describeParameter(p)),
          manualCount: v.document.parameters.filter((p) => PARAMS_BY_KEY.get(p.key)?.mode === 'manual').length,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
        };
      }),
    );
    presets.sort((a, b) => sortByName(a.preset, b.preset));
    return { presets, source: store.kind };
  }

  async function createPreset(input: unknown, meta: { author?: string | null; comment?: string | null } = {}): Promise<PresetView> {
    const document = validated(input);
    if (await store.getPreset(document.id)) {
      throw new ServiceError(409, 'preset-exists', `Пресет с кодом «${document.id}» уже есть`);
    }
    await assertMethodFree(document, null);
    const at = now();
    await store.insertPreset(
      { id: document.id, status: 'active', currentVersion: 1, createdAt: at, updatedAt: at },
      {
        presetId: document.id,
        version: 1,
        document,
        fingerprint: presetFingerprint(document),
        author: meta.author ?? null,
        comment: meta.comment ?? null,
        createdAt: at,
      },
    );
    return viewOf(document.id);
  }

  // Правка пресета: любое изменение содержимого — новая неизменная версия. Прежние
  // версии остаются: заказы ссылаются на ту, по которой их проверяли.
  async function updatePreset(
    id: string,
    input: unknown,
    meta: { author?: string | null; comment?: string | null } = {},
  ): Promise<{ view: PresetView; changed: boolean }> {
    const existing = await store.getPreset(id);
    if (!existing) throw new ServiceError(404, 'preset-not-found', `Пресет ${id} не найден`);
    const raw = (input ?? {}) as Partial<LayoutPreset>;
    if (raw.id !== id) {
      throw invalid('Код пресета менять нельзя: на него ссылаются корзины и заказы', {
        errors: [{ field: 'id', message: 'Код пресета менять нельзя' }],
      });
    }
    const document = validated(raw);
    await assertMethodFree(document, id);
    const current = await currentVersion(id, existing);
    if (JSON.stringify(current.document) === JSON.stringify(document)) {
      return { view: await viewOf(id), changed: false };
    }
    const at = now();
    const version = existing.currentVersion + 1;
    await store.insertPresetVersion({
      presetId: id,
      version,
      document,
      fingerprint: presetFingerprint(document),
      author: meta.author ?? null,
      comment: meta.comment ?? null,
      createdAt: at,
    });
    await store.updatePreset(id, { currentVersion: version, updatedAt: at });
    return { view: await viewOf(id), changed: true };
  }

  async function setStatus(id: string, status: unknown): Promise<PresetView> {
    if (status !== 'active' && status !== 'archived') throw invalid('Статус пресета: active или archived');
    const rec = await store.getPreset(id);
    if (!rec) throw new ServiceError(404, 'preset-not-found', `Пресет ${id} не найден`);
    if (rec.status !== status) {
      // повторная активация не должна ломать уникальность метода калькулятора
      if (status === 'active') await assertMethodFree((await currentVersion(id, rec)).document, id);
      await store.updatePreset(id, { status, updatedAt: now() });
    }
    return viewOf(id);
  }

  async function deletePreset(id: string): Promise<{ deleted: boolean }> {
    const rec = await store.getPreset(id);
    if (!rec) throw new ServiceError(404, 'preset-not-found', `Пресет ${id} не найден`);
    const usage = await store.presetUsage(id);
    if (usage.checks || usage.scenarios) {
      throw new ServiceError(
        409,
        'preset-in-use',
        `Пресет уже используется (проверок — ${usage.checks}, сценариев — ${usage.scenarios}). Архивируйте его вместо удаления.`,
      );
    }
    await store.deletePreset(id);
    return { deleted: true };
  }

  // История: от новой версии к первой; у каждой — расхождение с предыдущей.
  async function listVersions(id: string): Promise<Array<PresetVersionRecord & { diff: ReturnType<typeof diffParameters> }>> {
    if (!(await store.getPreset(id))) throw new ServiceError(404, 'preset-not-found', `Пресет ${id} не найден`);
    const versions = await store.listPresetVersions(id);
    return versions.map((v, i) => ({
      ...v,
      // самая старая версия в списке — первая: с ней сравнивать нечего
      diff: i === versions.length - 1 ? [] : diffParameters(versions[i + 1].document.parameters, v.document.parameters),
    }));
  }

  async function getVersion(id: string, version: number): Promise<PresetVersionRecord> {
    const v = await store.getPresetVersion(id, version);
    if (!v) throw new ServiceError(404, 'version-not-found', `Версия ${version} пресета ${id} не найдена`);
    return v;
  }

  function parameters(): ParameterDefView[] {
    return PARAMS.map((def) => ({
      key: def.key,
      title: def.title,
      short: def.short,
      kind: def.kind,
      mode: def.mode,
      modeLabel: PARAM_MODE_LABELS[def.mode],
      unit: def.unit ?? null,
      direction: def.direction ?? null,
      min: def.min ?? null,
      max: def.max ?? null,
      options: def.options ?? [],
      severities: [...def.severities],
      defaultSeverity: def.defaultSeverity,
      defaultValue: def.defaultValue ?? null,
      common: Boolean(def.common),
      hint: def.hint,
      issueIds: [...def.issueIds],
    }));
  }

  // ---- объекты макетов и проверки ----

  function decodeUpload(body: unknown): Uint8Array {
    const { pdfBase64 } = (body ?? {}) as { pdfBase64?: unknown };
    if (typeof pdfBase64 !== 'string' || !pdfBase64) throw invalid('Передайте pdfBase64 — содержимое PDF-файла');
    const bytes = new Uint8Array(Buffer.from(pdfBase64, 'base64'));
    // Некорректный PDF с заголовком проверка опишет сама — здесь отсекаем только чужие форматы.
    const header = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
    if (!header.includes('%PDF-')) throw invalid('Макет должен быть в формате PDF');
    return bytes;
  }

  async function saveLayout(bytes: Uint8Array, meta: { fileName?: string | null; uploadedBy?: string | null } = {}) {
    if (!bytes.length) throw invalid('Пустой файл');
    if (bytes.length > MAX_PDF_BYTES) throw new ServiceError(413, 'too-large', 'Файл больше 25 МБ');
    const layoutId = layoutIdOf(bytes);
    await objects.put(layoutId, bytes);
    const inserted = await store.insertObject({
      layoutId,
      fileName: basename(String(meta.fileName || 'макет.pdf')),
      size: bytes.length,
      uploadedBy: meta.uploadedBy ?? null,
      uploadedAt: now(),
    });
    const record = await store.getObject(layoutId);
    return {
      layoutId,
      fileName: record?.fileName ?? 'макет.pdf',
      size: record?.size ?? bytes.length,
      dedup: !inserted,
    };
  }

  function toReport(record: CheckRecord): ReportView {
    const counts = { error: 0, warning: 0, manual: 0 };
    for (const i of record.issues) counts[i.severity] += 1;
    return {
      checkId: record.checkId,
      layoutId: record.layoutId,
      presetId: record.presetId,
      presetName: record.presetName,
      presetVersion: record.presetVersion,
      presetFingerprint: record.presetFingerprint,
      checkedAt: record.checkedAt,
      ok: record.ok,
      issues: record.issues,
      counts,
    };
  }

  function toLineCheck(record: CheckRecord): scenario.LineCheck {
    return {
      checkId: record.checkId,
      ok: record.ok,
      issues: record.issues,
      presetId: record.presetId,
      presetVersion: record.presetVersion,
      presetFingerprint: record.presetFingerprint,
      checkedAt: record.checkedAt,
    };
  }

  // Проверка сохранённого объекта по текущей версии пресета (с кешем по тройке
  // «содержимое, пресет, версия»: тот же макет и та же версия — тот же отчёт).
  async function checkLayout(layoutId: string, presetId: string): Promise<CheckRecord> {
    if (!HEX64.test(layoutId)) throw new ServiceError(400, 'bad-layout-id', 'Некорректный идентификатор макета');
    if (!(await store.getObject(layoutId))) throw new ServiceError(404, 'layout-not-found', 'Макет не найден');
    const version = await currentVersion(presetId);
    const cached = await store.getCheck(layoutId, presetId, version.version);
    if (cached) return { ...cached, checkId: checkIdOf(layoutId, presetId, version.version) };
    const facts = await analyzePdf(await objects.get(layoutId), (data) => inflateSync(data));
    const { ok, issues } = runCheck(facts, version.document);
    const record: CheckRecord = {
      checkId: checkIdOf(layoutId, presetId, version.version),
      layoutId,
      presetId,
      presetVersion: version.version,
      presetFingerprint: version.fingerprint,
      presetName: version.document.name,
      ok,
      issues,
      facts,
      checkedAt: now(),
    };
    await store.insertCheck(record);
    return record;
  }

  // Загрузка макета из JSON-запроса: объект уходит в контентно-адресуемое хранилище.
  async function upload(body: unknown, meta: { uploadedBy?: string | null } = {}) {
    const { fileName } = (body ?? {}) as { fileName?: unknown };
    return saveLayout(decodeUpload(body), {
      fileName: typeof fileName === 'string' ? fileName : null,
      uploadedBy: meta.uploadedBy,
    });
  }

  // Проверка сохранённого объекта в форме API — с именем файла: кабинет сайта сохраняет
  // макет в «Мои макеты» только после такой проверки.
  async function checkLayoutView(layoutId: string, presetId: string): Promise<{ layoutId: string; fileName: string; report: ReportView }> {
    const record = await checkLayout(layoutId, presetId);
    const object = await store.getObject(layoutId);
    return { layoutId, fileName: object?.fileName ?? 'макет.pdf', report: toReport(record) };
  }

  async function uploadAndCheck(body: unknown, meta: { uploadedBy?: string | null } = {}): Promise<{ layoutId: string; fileName: string; dedup: boolean; report: ReportView }> {
    const { presetId } = (body ?? {}) as { presetId?: string; fileName?: string };
    if (typeof presetId !== 'string' || !presetId) throw invalid('Укажите presetId — пресет техтребований');
    const saved = await upload(body, meta);
    const report = await checkLayout(saved.layoutId, presetId);
    return { layoutId: saved.layoutId, fileName: saved.fileName, dedup: saved.dedup, report: toReport(report) };
  }

  // Сухая проверка для редактора: те же правила, что при сохранении, но без записи.
  function validate(input: unknown): { valid: boolean; errors: ReturnType<typeof validatePreset> } {
    const errors = validatePreset(input);
    return { valid: errors.length === 0, errors };
  }

  // ---- сценарии корзин ----

  async function getScenarioRecord(id: string): Promise<ScenarioRecord> {
    const rec = await store.getScenario(id);
    if (!rec) throw new ServiceError(404, 'scenario-not-found', `Сценарий ${id} не найден`);
    return rec;
  }

  function parseLines(input: unknown): scenario.ScenarioLineInput[] {
    if (!Array.isArray(input)) throw invalid('lines должен быть массивом строк корзины');
    const lines = input.map((l, i) => {
      const line = l as { lineId?: unknown; presetId?: unknown } | null;
      if (!line || typeof line.lineId !== 'string' || !line.lineId || typeof line.presetId !== 'string') {
        throw invalid(`lines[${i}]: нужны lineId (строка корзины) и presetId (пресет техтребований)`);
      }
      return { lineId: line.lineId, presetId: line.presetId };
    });
    return lines;
  }

  async function assertPresetsKnown(lines: scenario.ScenarioLineInput[], { activeOnly }: { activeOnly: boolean }): Promise<void> {
    for (const line of lines) {
      const rec = await store.getPreset(line.presetId);
      if (!rec) throw invalid(`Пресет «${line.presetId}» не найден (строка ${line.lineId})`);
      if (activeOnly && rec.status !== 'active') throw invalid(`Пресет «${line.presetId}» в архиве — выберите другой (строка ${line.lineId})`);
    }
  }

  // Строки, которых ещё не было в сценарии (новая позиция или другая технология), — только
  // с активным пресетом. Строка, уже стоявшая в сценарии со своим пресетом, переживает
  // архивацию технологии: начатую корзину можно оформить как прежде.
  const freshLines = (before: scenario.Scenario, lines: scenario.ScenarioLineInput[]): scenario.ScenarioLineInput[] => {
    const known = new Set(before.lines.map((l) => `${l.lineId}\u0000${l.presetId}`));
    return lines.filter((l) => !known.has(`${l.lineId}\u0000${l.presetId}`));
  };

  // Новые строки сценария проверяет модуль, поэтому пресет каждой должен существовать,
  // а пресет новых строк — быть активным.
  async function assertLinesAcceptable(before: scenario.Scenario, lines: scenario.ScenarioLineInput[]): Promise<void> {
    await assertPresetsKnown(lines, { activeOnly: false });
    await assertPresetsKnown(freshLines(before, lines), { activeOnly: true });
  }

  // Имена и текущие версии пресетов строк — для ответов и для поиска устаревших отчётов.
  async function presetInfoOf(state: scenario.Scenario): Promise<Map<string, PresetInfo>> {
    const info = new Map<string, PresetInfo>();
    for (const line of state.lines) {
      if (info.has(line.presetId)) continue;
      const rec = await store.getPreset(line.presetId);
      const version = rec ? await currentVersion(line.presetId, rec) : null;
      info.set(line.presetId, { name: version?.document.name ?? line.presetId, version: version?.version ?? 0 });
    }
    return info;
  }

  const isStale = (line: scenario.ScenarioLine, info: Map<string, PresetInfo>): boolean => {
    const check = line.layout.state === 'attached' ? line.layout.check : line.layout.state === 'detached' ? line.layout.lastCheck : null;
    return check ? check.presetId !== line.presetId || check.presetVersion !== (info.get(line.presetId)?.version ?? 0) : false;
  };

  function verdictView(state: scenario.Scenario, info: Map<string, PresetInfo>): VerdictView {
    const v = scenario.scenarioVerdict(state);
    return {
      blocked: v.blocked,
      iteration: v.iteration,
      options: v.options,
      attached: v.attached,
      detached: v.detached,
      failing: v.failing.map((f) => ({
        lineId: f.lineId,
        presetId: f.presetId,
        presetName: info.get(f.presetId)?.name ?? f.presetId,
        layoutId: f.layoutId,
        fileName: f.fileName,
        issues: f.issues,
        errors: f.issues.filter((i) => i.severity === 'error').length,
      })),
    };
  }

  async function scenarioView(rec: ScenarioRecord): Promise<ScenarioView> {
    const info = await presetInfoOf(rec.state);
    return {
      id: rec.state.id,
      cartId: rec.state.cartId,
      customerId: rec.state.customerId,
      iteration: rec.state.iteration,
      status: rec.state.status,
      orderId: rec.state.orderId,
      lines: rec.state.lines.map((line) => ({
        lineId: line.lineId,
        presetId: line.presetId,
        presetName: info.get(line.presetId)?.name ?? line.presetId,
        layout: line.layout,
        stale: isStale(line, info),
      })),
      decisions: rec.state.decisions,
      permit: rec.state.permit ? { token: rec.state.permit.token, mode: rec.state.permit.mode, issuedAt: rec.state.permit.issuedAt } : null,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  async function saveScenario(rec: ScenarioRecord, state: scenario.Scenario): Promise<ScenarioRecord> {
    const updated: ScenarioRecord = {
      ...rec,
      customerId: state.customerId ?? rec.customerId,
      status: state.status,
      state,
      updatedAt: state.updatedAt,
    };
    await store.updateScenario(updated);
    return updated;
  }

  async function response(rec: ScenarioRecord, extra: Record<string, unknown> = {}) {
    const info = await presetInfoOf(rec.state);
    return { scenario: await scenarioView(rec), verdict: verdictView(rec.state, info), ...extra };
  }

  // Пресет могли изменить после проверки: такие отчёты пересчитываются тем же макетом.
  async function refreshStale(state: scenario.Scenario): Promise<scenario.Scenario> {
    const info = await presetInfoOf(state);
    let next = state;
    for (const line of state.lines) {
      if (line.layout.state !== 'attached' || !isStale(line, info)) continue;
      const check = await checkLayout(line.layout.layoutId, line.presetId);
      next = scenario.refreshLineCheck(next, line.lineId, toLineCheck(check), now());
    }
    return next;
  }

  async function openScenario(input: unknown): Promise<Record<string, unknown>> {
    const body = (input ?? {}) as { cartId?: unknown; customerId?: unknown; lines?: unknown };
    if (typeof body.cartId !== 'string' || !body.cartId) throw invalid('Укажите cartId — идентификатор корзины сайта');
    const lines = parseLines(body.lines);
    const customerId = typeof body.customerId === 'string' && body.customerId ? body.customerId : null;
    const existing = await store.findOpenScenarioByCart(body.cartId);
    if (existing) {
      await assertLinesAcceptable(existing.state, lines);
      let state = scenario.syncLines(existing.state, lines, now());
      state = { ...state, customerId: customerId ?? state.customerId };
      const updated = await saveScenario(existing, state);
      return response(updated);
    }
    await assertPresetsKnown(lines, { activeOnly: true }); // новый сценарий — только действующие технологии
    const at = now();
    const state = scenario.createScenario({ id: randomUUID(), cartId: body.cartId, customerId, lines, now: at });
    await store.insertScenario({ id: state.id, cartId: state.cartId, customerId, status: state.status, state, createdAt: at, updatedAt: at });
    return response(await getScenarioRecord(state.id));
  }

  async function syncScenario(id: string, input: unknown): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const rec = await getScenarioRecord(id);
      const lines = parseLines(input);
      await assertLinesAcceptable(rec.state, lines);
      const state = scenario.syncLines(rec.state, lines, now());
      return response(await saveScenario(rec, state));
    });
  }

  async function attachLayout(id: string, lineId: string, input: unknown): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const body = (input ?? {}) as { pdfBase64?: string; fileName?: string; layoutId?: string; uploadedBy?: string | null };
      const rec = await getScenarioRecord(id);
      const line = rec.state.lines.find((l) => l.lineId === lineId);
      if (!line) throw new scenario.ScenarioError('line-not-found', `В сценарии нет строки ${lineId}`);
      // либо новый файл, либо уже сохранённый объект (макет из кабинета)
      const saved = body.layoutId
        ? await existingLayout(body.layoutId)
        : await saveLayout(decodeUpload(body), { fileName: body.fileName, uploadedBy: body.uploadedBy ?? rec.state.customerId });
      const check = await checkLayout(saved.layoutId, line.presetId);
      const state = scenario.setLineLayout(
        rec.state,
        lineId,
        {
          state: 'attached',
          layoutId: saved.layoutId,
          fileName: saved.fileName,
          source: body.layoutId ? 'library' : 'upload',
          check: toLineCheck(check),
        },
        now(),
      );
      const updated = await saveScenario(rec, state);
      return response(updated, { report: toReport(check) });
    });
  }

  // Ссылка на сохранённый объект: из кабинета клиента или повторная проверка того же файла.
  async function existingLayout(layoutId: string): Promise<{ layoutId: string; fileName: string }> {
    if (!HEX64.test(layoutId)) throw new ServiceError(400, 'bad-layout-id', 'Некорректный идентификатор макета');
    const object = await store.getObject(layoutId);
    if (!object) throw new ServiceError(404, 'layout-not-found', 'Макет не найден');
    return { layoutId, fileName: object.fileName };
  }

  // Файл макета — байты сохранённого объекта (заказ хранит ссылку, не копию).
  async function readLayout(layoutId: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    const saved = await existingLayout(layoutId);
    try {
      return { bytes: await objects.get(layoutId), fileName: saved.fileName };
    } catch {
      throw new ServiceError(410, 'layout-file-missing', `Файл макета ${layoutId.slice(0, 12)} отсутствует в хранилище объектов`);
    }
  }

  // Повторный запуск проверки строки: тот же файл, свежая версия пресета.
  async function recheckLine(id: string, lineId: string): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const rec = await getScenarioRecord(id);
      const line = rec.state.lines.find((l) => l.lineId === lineId);
      if (!line) throw new scenario.ScenarioError('line-not-found', `В сценарии нет строки ${lineId}`);
      if (line.layout.state === 'none') throw invalid('К строке не прикреплён макет — загрузите PDF');
      const { layoutId, fileName, source } = line.layout;
      const check = await checkLayout(layoutId, line.presetId);
      const state = scenario.setLineLayout(
        rec.state,
        lineId,
        { state: 'attached', layoutId, fileName, source, check: toLineCheck(check) },
        now(),
      );
      return response(await saveScenario(rec, state), { report: toReport(check) });
    });
  }

  async function removeLayout(id: string, lineId: string): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const rec = await getScenarioRecord(id);
      const state = scenario.setLineLayout(rec.state, lineId, { state: 'none' }, now());
      return response(await saveScenario(rec, state));
    });
  }

  function imprintsView(state: scenario.Scenario, info: Map<string, PresetInfo>): ImprintView[] {
    return scenario.imprintsOf(state).map((im) => ({
      lineId: im.lineId,
      presetId: im.presetId,
      presetName: info.get(im.presetId)?.name ?? im.presetId,
      layoutId: im.layoutId,
      fileName: im.fileName,
      source: im.source,
      needsRevision: im.needsRevision,
      report: {
        checkId: im.check.checkId,
        layoutId: im.layoutId,
        presetId: im.presetId,
        presetName: info.get(im.presetId)?.name ?? im.presetId,
        presetVersion: im.check.presetVersion,
        presetFingerprint: im.check.presetFingerprint,
        checkedAt: im.check.checkedAt,
        ok: im.check.ok,
        issues: im.check.issues,
        counts: {
          error: im.check.issues.filter((i) => i.severity === 'error').length,
          warning: im.check.issues.filter((i) => i.severity === 'warning').length,
          manual: im.check.issues.filter((i) => i.severity === 'manual').length,
        },
      },
    }));
  }

  // Решение сценария перед оформлением: либо разрешение (макеты присоединяются
  // к заказу), либо запрет с двумя вариантами действий. Разрешение «с доработкой»
  // выдаётся решением клиента и живёт, пока состав корзины и макеты не изменились —
  // любое изменение его гасит, поэтому ненулевое разрешение всегда действительно.
  async function resolve(id: string): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const rec = await getScenarioRecord(id);
      // завершённый сценарий — история заказа: разрешение по нему больше не выдаётся
      if (rec.state.status === 'completed') {
        throw new scenario.ScenarioError('scenario-completed', `Сценарий уже завершён заказом ${rec.state.orderId ?? ''}`.trim());
      }
      const state = await refreshStale(rec.state);
      const info = await presetInfoOf(state);
      const verdict = verdictView(state, info);
      const updated = state === rec.state ? rec : await saveScenario(rec, state);
      if (state.permit?.mode === 'revision') {
        return {
          allowed: true,
          mode: 'revision',
          permitToken: state.permit.token,
          verdict,
          terms: await getRevisionTerms(),
          imprints: imprintsView(state, info),
          scenario: await scenarioView(updated),
        };
      }
      if (verdict.blocked) {
        return { allowed: false, verdict, terms: await getRevisionTerms(), scenario: await scenarioView(updated) };
      }
      const permitted = scenario.issueCleanPermit(state, randomUUID(), now());
      const saved = await saveScenario(rec, permitted);
      return {
        allowed: true,
        mode: permitted.permit?.mode ?? null,
        permitToken: permitted.permit?.token ?? null,
        verdict,
        imprints: imprintsView(permitted, info),
        scenario: await scenarioView(saved),
      };
    });
  }

  async function decide(id: string, input: unknown): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const body = (input ?? {}) as { decision?: unknown; termsVersion?: unknown };
      const rec = await getScenarioRecord(id);
      if (body.decision !== 'save-without-layout' && body.decision !== 'order-with-revision') {
        throw invalid('decision: save-without-layout (сохранить корзину без макета) или order-with-revision (оформить с доработкой)');
      }
      let state = await refreshStale(rec.state);
      const extra: Record<string, unknown> = {};
      if (body.decision === 'save-without-layout') {
        state = scenario.saveWithoutLayout(state, now());
      } else {
        const terms = await getRevisionTerms();
        const version = Number(body.termsVersion);
        if (!Number.isInteger(version) || version < 1) {
          throw invalid('Для оформления с доработкой нужно согласие: передайте termsVersion — версию прочитанных условий');
        }
        state = scenario.orderWithRevision(
          state,
          {
            termsVersion: version,
            termsFingerprint: terms.fingerprint,
            currentTermsVersion: terms.version,
            token: randomUUID(),
          },
          now(),
        );
        extra.permitToken = state.permit?.token ?? null;
        extra.mode = 'revision';
      }
      const updated = await saveScenario(rec, state);
      return response(updated, extra);
    });
  }

  // Сайт оформил заказ: сценарий закрывается, макеты с отчётами уходят в заказ.
  async function complete(id: string, input: unknown): Promise<Record<string, unknown>> {
    return wrap(async () => {
      const body = (input ?? {}) as { token?: unknown; orderId?: unknown };
      if (typeof body.token !== 'string' || !body.token) throw invalid('Передайте token — разрешение на оформление');
      if (typeof body.orderId !== 'string' || !body.orderId) throw invalid('Передайте orderId — номер оформленного заказа');
      const rec = await getScenarioRecord(id);
      const state = scenario.completeScenario(rec.state, { token: body.token, orderId: body.orderId }, now());
      const updated = await saveScenario(rec, state);
      const info = await presetInfoOf(state);
      return {
        scenarioId: state.id,
        orderId: state.orderId,
        mode: state.permit?.mode ?? null,
        iteration: state.iteration,
        agreement: state.permit?.agreement ?? null,
        imprints: imprintsView(state, info),
      };
    });
  }

  async function getScenario(id: string): Promise<Record<string, unknown>> {
    return response(await getScenarioRecord(id));
  }

  // ---- условия доработки макета ----

  async function getRevisionTerms(): Promise<RevisionTermsView> {
    const rec = await store.getSetting<TermsValue>(TERMS_KEY);
    if (!rec) return { version: 1, text: DEFAULT_REVISION_TERMS, fingerprint: hashString(DEFAULT_REVISION_TERMS), updatedAt: null };
    return { version: rec.value.version, text: rec.value.text, fingerprint: rec.value.fingerprint, updatedAt: rec.updatedAt };
  }

  async function setRevisionTerms(input: unknown): Promise<RevisionTermsView> {
    const { text } = (input ?? {}) as { text?: unknown };
    const body = typeof text === 'string' ? text.trim() : '';
    if (body.length < 20) throw invalid('Опишите условия доработки макета (не короче 20 символов)');
    if (body.length > 5000) throw invalid('Условия доработки — не длиннее 5000 символов');
    const current = await getRevisionTerms();
    const value: TermsValue = { version: current.version + 1, text: body, fingerprint: hashString(body) };
    await store.putSetting(TERMS_KEY, value, now());
    return { version: value.version, text: value.text, fingerprint: value.fingerprint, updatedAt: now() };
  }

  // ---- запуск ----

  // Предустановленные пресеты gifts.ru ставятся один раз: отсутствующие добавляются,
  // существующие не трогаются — их уже могли изменить в админке.
  async function init(): Promise<{ store: Store['kind']; seeded: number }> {
    await store.init();
    await objects.init();
    const seed = loadPresets(options.seedRoot);
    let seeded = 0;
    for (const document of seed.presets) {
      const at = now();
      const installed = await store.installPresetIfAbsent(
        { id: document.id, status: 'active', currentVersion: 1, createdAt: at, updatedAt: at },
        {
          presetId: document.id,
          version: 1,
          document,
          fingerprint: presetFingerprint(document),
          author: 'seed',
          comment: 'Предустановленный пресет gifts.ru',
          createdAt: at,
        },
      );
      if (installed) seeded += 1;
    }
    return { store: store.kind, seeded };
  }

  return {
    init,
    health: async () => ({ ok: true, store: store.kind }),
    // пресеты
    listPresets,
    catalog,
    getPreset: viewOf,
    createPreset,
    updatePreset,
    setStatus,
    deletePreset,
    listVersions,
    getVersion,
    getRevisionTerms,
    setRevisionTerms,
    parameters,
    validate,
    // макеты
    upload,
    saveLayout,
    readLayout,
    checkLayout,
    checkLayoutView,
    uploadAndCheck,
    // сценарии
    openScenario,
    syncScenario,
    getScenario,
    attachLayout,
    recheckLine,
    removeLayout,
    resolve,
    decide,
    complete,
    // для HTTP-слоя и тестов
    toReport,
  };
}

export type LayoutService = ReturnType<typeof createLayoutService>;
