// Хранилище макетов — Git-метод.
//
// Объекты: файлы в backend/uploads/<sha256>.pdf — имя файла = SHA-256 содержимого.
// layoutId — тот же хеш: идентичность макета — его содержимое. Повторная загрузка того же
// файла даёт тот же id и не создаёт второй копии (дедупликация). Изменить сохранённый
// макет нельзя в принципе: эндпоинтов изменения нет, а «изменённый» файл — это другой
// объект с другим хешем. Единственная операция над сохранённым в кабинете макетом —
// удаление ссылки; файлы-объекты живут, пока на них ссылается хоть один заказ.
//
// Индекс объектов — backend/layouts.json: метаданные загрузки + кеш проверок по парам
// (содержимое, технология). То же содержимое + та же технология = тот же отчёт; кеш
// привязан к отпечатку ТТ (specFingerprint), поэтому изменение требований автоматически
// перезапускает проверку. Ссылки кабинета — backend/library.json: у клиента — список
// «макет для такой-то технологии» (макет сохраняется только после прошедшей проверки).
//
// Справочник техтребований — как пресеты: таблица layout_specs в PostgreSQL, автосев из
// seed/layout-specs.json при первом старте; без БД — фолбэк на тот же JSON. Редактирование
// требований — следующий этап: данные уже в БД, отсюда и читаются.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const nodeInflate = (data) => zlib.inflateSync(data);

// Ошибка с HTTP-статусом: роуты бэкенда превращают её в код ответа.
const httpError = (status, message) => Object.assign(new Error(message), { status });

function makeLayoutStore({ root, pool, specsPath, moduleRoot }) {
  // moduleRoot — где лежит репозиторий с layout/ (в Docker отличается от root данных);
  // в тестах хранилище работает во временном каталоге, а модуль — из репозитория.
  const mroot = moduleRoot ?? root;
  const { analyzePdf, checkLayout, specFingerprint } = require(path.join(mroot, 'layout/src/index.ts'));
  const { validateSpecs } = require(path.join(mroot, 'layout/src/load.ts'));

  const dir = {
    uploads: path.join(root, 'backend', 'uploads'),
    index: path.join(root, 'backend', 'layouts.json'),
    library: path.join(root, 'backend', 'library.json'),
  };
  // Справочник ТТ — часть репозитория (seed/), а не runtime-данных: путь от moduleRoot.
  const specsFile = specsPath ?? path.join(mroot, 'seed', 'layout-specs.json');
  fs.mkdirSync(dir.uploads, { recursive: true });

  const readJson = (p, dflt) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; }
  };
  const writeJson = (p, data) => fs.writeFileSync(p, JSON.stringify(data, null, 2));

  // layoutId → { fileName, size, uploadedAt, uploadedBy, checks: { techId → отчёт } }
  const index = readJson(dir.index, {});
  // customerId → [{ layoutId, techId, savedAt }]
  const library = readJson(dir.library, {});

  let specs = null; // { common, byId: Map, source: 'database' | 'files' }

  // ---- справочник ТТ: БД → автосев из JSON → фолбэк на JSON ----
  async function loadSpecsFromDb() {
    if (!pool) return null;
    try {
      let rows;
      try {
        rows = (await pool.query('SELECT tech_id, spec FROM layout_specs')).rows;
      } catch {
        // старая БД без таблицы — создаём и засеваем
        await pool.query(
          'CREATE TABLE IF NOT EXISTS layout_specs (' +
            'tech_id VARCHAR(64) PRIMARY KEY, spec JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)',
        );
        rows = (await pool.query('SELECT tech_id, spec FROM layout_specs')).rows;
      }
      if (!rows.length) {
        // автосев: seed/layout-specs.json — единственный источник данных справочника
        const catalog = loadSpecsFile();
        for (const t of catalog.technologies) {
          await pool.query(
            'INSERT INTO layout_specs (tech_id, spec) VALUES ($1, $2) ON CONFLICT (tech_id) DO NOTHING',
            [t.id, JSON.stringify(t)],
          );
        }
        await pool.query(
          "INSERT INTO layout_specs (tech_id, spec) VALUES ('common', $1) ON CONFLICT (tech_id) DO NOTHING",
          [JSON.stringify(catalog.common)],
        );
        rows = (await pool.query('SELECT tech_id, spec FROM layout_specs')).rows;
      }
      const common = rows.find((r) => r.tech_id === 'common');
      const byId = new Map();
      for (const r of rows) if (r.tech_id !== 'common') byId.set(r.tech_id, r.spec);
      if (!common || byId.size === 0) return null;
      validateSpecs({ common: common.spec, technologies: [...byId.values()] });
      return { common: common.spec, byId, source: 'database' };
    } catch {
      return null; // БД недоступна — фолбэк на файл
    }
  }

  function loadSpecsFile() {
    const catalog = JSON.parse(fs.readFileSync(specsFile, 'utf8'));
    validateSpecs(catalog);
    return catalog;
  }

  async function initSpecs() {
    specs = await loadSpecsFromDb();
    if (!specs) {
      const catalog = loadSpecsFile();
      specs = { common: catalog.common, byId: new Map(catalog.technologies.map((t) => [t.id, t])), source: 'files' };
    }
    return specs;
  }

  function specsList() {
    const technologies = [...specs.byId.values()].sort(
      (a, b) => a.group.localeCompare(b.group, 'ru') || a.name.localeCompare(b.name, 'ru'),
    );
    return { common: specs.common, technologies, source: specs.source };
  }

  function getSpec(techId) {
    const s = specs?.byId.get(techId);
    if (!s) throw httpError(404, `Неизвестная технология нанесения: ${techId}`);
    return s;
  }

  // ---- объекты (Git-метод) ----
  function saveLayout(bytes, { fileName, uploadedBy }) {
    const layoutId = crypto.createHash('sha256').update(bytes).digest('hex');
    const filePath = path.join(dir.uploads, layoutId + '.pdf');
    const dedup = index[layoutId] != null;
    if (!dedup) fs.writeFileSync(filePath, bytes);
    if (!index[layoutId]) {
      index[layoutId] = {
        layoutId,
        fileName: path.basename(String(fileName || 'макет.pdf')),
        size: bytes.length,
        uploadedAt: new Date().toISOString(),
        uploadedBy: uploadedBy ?? null,
        checks: {},
      };
      writeJson(dir.index, index);
    }
    return { layoutId, dedup, entry: index[layoutId] };
  }

  function getEntry(layoutId) {
    const e = index[String(layoutId)];
    if (!e) throw httpError(404, 'Макет не найден');
    return e;
  }

  function readBytes(layoutId) {
    getEntry(layoutId);
    const filePath = path.join(dir.uploads, `${layoutId}.pdf`);
    if (!fs.existsSync(filePath)) throw httpError(404, 'Файл макета отсутствует');
    return new Uint8Array(fs.readFileSync(filePath));
  }

  // ---- проверка с кешом по (содержимое, технология) ----
  async function checkLayoutById(layoutId, techId) {
    const entry = getEntry(layoutId);
    const spec = getSpec(techId);
    const fp = specFingerprint(spec, specs.common);
    const cached = entry.checks?.[techId];
    if (cached && cached.specFingerprint === fp) return cached;
    const facts = await analyzePdf(readBytes(layoutId), nodeInflate);
    const { ok, issues } = checkLayout(facts, spec, specs.common);
    const report = {
      techId,
      techName: spec.name,
      checkedAt: new Date().toISOString(),
      ok,
      issues,
      specFingerprint: fp,
      facts,
    };
    entry.checks = entry.checks ?? {};
    entry.checks[techId] = report;
    writeJson(dir.index, index);
    return report;
  }

  // ---- библиотека кабинета ----
  function listSaved(customerId) {
    const items = library[customerId] ?? [];
    return items.map(({ layoutId, techId, savedAt }) => {
      const e = index[layoutId];
      const report = e?.checks?.[techId];
      return {
        layoutId,
        techId,
        techName: specs?.byId.get(techId)?.name ?? techId,
        fileName: e?.fileName ?? '(файл не найден)',
        size: e?.size ?? null,
        savedAt,
        ok: report ? report.ok : null,
        issueCount: report ? report.issues.filter((i) => i.severity === 'error').length : null,
      };
    });
  }

  async function addSaved(customerId, layoutId, techId) {
    getEntry(layoutId);
    getSpec(techId);
    const report = await checkLayoutById(layoutId, techId);
    if (!report.ok) {
      throw httpError(409, 'Макет не прошёл проверку по этой технологии — сохранить в кабинет нельзя');
    }
    const items = library[customerId] ?? (library[customerId] = []);
    let savedAt = new Date().toISOString();
    if (!items.some((i) => i.layoutId === layoutId && i.techId === techId)) {
      items.push({ layoutId, techId, savedAt });
      writeJson(dir.library, library);
    } else {
      savedAt = items.find((i) => i.layoutId === layoutId && i.techId === techId).savedAt;
    }
    return { layoutId, techId, savedAt };
  }

  function removeSaved(customerId, layoutId, techId) {
    const items = library[customerId] ?? [];
    const idx = items.findIndex((i) => i.layoutId === layoutId && i.techId === techId);
    if (idx < 0) throw httpError(404, 'Макет не найден в кабинете');
    items.splice(idx, 1);
    writeJson(dir.library, library);
    // Файл-объект не удаляем: на него могут ссылаться заказы и строки корзины (Git-метод).
  }

  return {
    initSpecs,
    specsList,
    getSpec,
    saveLayout,
    getEntry,
    readBytes,
    checkLayoutById,
    listSaved,
    addSaved,
    removeSaved,
  };
}

module.exports = { makeLayoutStore };
