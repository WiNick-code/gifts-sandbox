// Сборка демо-страниц: ядро движка + данные встраиваются в каждый самодостаточный HTML.
// node scripts/build-web.ts  →  dist/index.html, dist/admin.html, dist/layout.html (+ статические)
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import { loadCatalog } from '../engine/src/load.ts';
import { buildTermIndex } from '../engine/src/terms.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

// Один модуль → кусок без import/export, для сборки в общий скрипт страницы.
// Годится и для TypeScript (типы стираются), и для JavaScript.
function inlineModule(file: string): string {
  const js = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' })
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
    .replace(/^export (?=(async )?function|const|let|class)/gm, '');
  if (/^\s*(import|export)\s/m.test(js)) throw new Error(`Не удалось развернуть модуль ${file}`);
  return js.trim();
}

// Порядок важен: модуль идёт после тех, от кого зависит. Файлы только с типами не нужны.
const MODULES = ['money', 'terms', 'price', 'order', 'validate'];

export function bundleEngine(): string {
  return MODULES.map((m) => `// ---- ${m}.ts ----\n${inlineModule(join(root, 'engine/src', `${m}.ts`))}\n`).join('\n');
}

export function bundleData(): string {
  const c = loadCatalog(root);
  const data = {
    products: [...c.products.values()],
    customers: [...c.customers.values()],
    terms: c.terms,
    presets: [...(c.mechanics?.values() ?? [])],
  };
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

// Модуль проверки макетов (layout/) — как ядро движка, самодостаточным куском: парсер PDF,
// анализ фактов, реестр контрольных параметров, пресеты и сопоставление с ними.
// Сценарий корзины входит для демо-страницы: её автомат — тот же код, что в сервисе.
// Файлы только с типами не входят.
const LAYOUT_MODULES = ['pdf', 'analyze', 'issues', 'params', 'preset', 'check', 'scenario'];

export function bundleLayout(): string {
  return LAYOUT_MODULES.map((m) => `// ---- layout/${m}.ts ----\n${inlineModule(join(root, 'layout/src', `${m}.ts`))}\n`).join('\n');
}

// Каталог, поиск и подсказки — код самого бэкенда (backend/src/catalog-fallback.js):
// то, что сайт делает без Elasticsearch, в статичной странице выполняется буквально.
// CommonJS-модуль разворачивается в тело IIFE: экспорт становится return.
export function bundleCatalogFallback(): string {
  const src = readFileSync(join(root, 'backend/src/catalog-fallback.js'), 'utf8');
  const marker = 'module.exports = { toRows, byName, listCategories, listProducts, productById, search, autocomplete };';
  if (!src.includes(marker)) throw new Error('backend/src/catalog-fallback.js: не найдена строка module.exports');
  return src.replace(marker, 'return { toRows, byName, listCategories, listProducts, productById, search, autocomplete };').trim();
}

// Цена нанесения — правила калькулятора (frontend/lib/imprint-rules.js, копия calculator/main.py,
// сверененная тестом): в браузере сервиса калькулятора нет.
export function bundleImprintRules(): string {
  return inlineModule(join(root, 'frontend/lib/imprint-rules.js'));
}

// Условия доработки макета — из кода модуля (DEFAULT_REVISION_TERMS), а не копия в шаблоне:
// текст, с которым клиент соглашается в демке, — тот же, что в сервисе.
export function bundleRevisionTerms(): string {
  const src = readFileSync(join(root, 'layout-service/src/service.ts'), 'utf8');
  const block = src.match(/export const DEFAULT_REVISION_TERMS = (\[[\s\S]*?\])\.join\('\\n'\);/);
  if (!block) throw new Error('layout-service/src/service.ts: не найден DEFAULT_REVISION_TERMS');
  const lines = [...block[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  if (!lines.length) throw new Error('layout-service/src/service.ts: DEFAULT_REVISION_TERMS пуст');
  return JSON.stringify(lines.join('\n')).replace(/</g, '\\u003c');
}

// Данные каталога прототипа (для страницы «Каталог и корзина»): товары и клиенты —
// те же, что читает бэкенд из фолбэк-JSON, условия — те же файлы rules-prototype,
// из которых бэкенд собирает правила. Обход как в backend/src/engine.js loadTerms.
export function bundleShopData(): string {
  const products = JSON.parse(readFileSync(join(root, 'seed/prototype-products.json'), 'utf8'));
  const customers = JSON.parse(readFileSync(join(root, 'seed/prototype-customers.json'), 'utf8'));
  const terms: unknown[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('._')) continue; // AppleDouble с внешних дисков
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!name.endsWith('.json')) continue;
      const data: { terms?: unknown[]; document?: unknown } = JSON.parse(readFileSync(p, 'utf8'));
      for (const t of data.terms ?? []) terms.push({ ...(t as object), document: (t as { document?: unknown }).document ?? data.document });
    }
  };
  walk(join(root, 'rules-prototype'));
  return JSON.stringify({ products, customers, terms }).replace(/</g, '\\u003c');
}

// Ядро конструктора КП (proposal/src) — тем же способом, что движок: самодостаточным куском.
// Порядок важен: модуль идёт после тех, от кого зависит. Файлы только с типами не входят,
// index.ts (точка входа для Node) — тоже: сборка разворачивает модули по одному.
const PROPOSAL_MODULES = ['date', 'text', 'rich', 'seller', 'image', 'templates', 'overrides', 'imprint', 'snapshot', 'resolve', 'analytics', 'lineage', 'xml', 'zip', 'xlsx', 'docx', 'kp-css', 'html', 'cabinet', 'views'];

export function bundleProposal(): string {
  return PROPOSAL_MODULES.map((m) => `// ---- proposal/${m}.ts ----\n${inlineModule(join(root, 'proposal/src', `${m}.ts`))}\n`).join('\n');
}

// Общие браузерные модули без импортов: один и тот же код встаёт в статику и импортируется Next-страницами.
export function bundleRichEditor(): string {
  return inlineModule(join(root, 'frontend/lib/rich-editor.js'));
}

export function bundleKpAnalytics(): string {
  return inlineModule(join(root, 'frontend/lib/kp-analytics.js'));
}

// Данные страницы КП: тот же каталог прототипа, что у «Каталога и корзины», плюс иллюстрации
// товаров — SVG из seed/prototype-images.json (кладёт scripts/gen-product-images.ts) как data:-URI.
export function bundleProposalData(): string {
  const images: Record<string, string> = JSON.parse(readFileSync(join(root, 'seed/prototype-images.json'), 'utf8'));
  const dataUrl = (svg: string): string => `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  return JSON.stringify({ ...JSON.parse(bundleShopData()), images: Object.fromEntries(Object.entries(images).map(([sku, svg]) => [sku, dataUrl(svg)])) }).replace(
    /</g,
    '\\u003c',
  );
}

// Предустановленные пресеты техтребований: страница проверки выбирает из них,
// админка в демо-режиме (без сервиса) начинает с них же.
export function bundleLayoutSpecs(): string {
  const seed = JSON.parse(readFileSync(join(root, 'seed/layout-presets.json'), 'utf8'));
  return JSON.stringify({ presets: seed.presets }).replace(/</g, '\\u003c');
}

// Страница с движком: витрина, админка акций, пресеты механик и настройка акции
// собираются одинаково: общий движок + данные + палитра + переключатель палитры.
// Страницы проверки макета, админки пресетов и демо корзины — тот же рецепт,
// но с ядром layout/ и сидом пресетов.
const LAYOUT_PAGES = new Set(['layout.html', 'layout-admin.html', 'cart-demo.html']);

export function buildPage(template = 'index.html'): string {
  const tpl = readFileSync(join(root, 'web', template), 'utf8');
  if (!tpl.includes('/*__ENGINE__*/') || !tpl.includes('/*__DATA__*/null')) throw new Error(`В шаблоне ${template} нет меток сборки`);
  const layoutPage = LAYOUT_PAGES.has(template);
  const shopPage = template === 'catalog.html';
  const proposalPage = template === 'proposal.html';
  const theme = readFileSync(join(root, 'web/theme.css'), 'utf8');
  const palette = readFileSync(join(root, 'web/palette.js'), 'utf8');
  const html = tpl
    // CSS-палитра: отдельный файл при сборке становится инлайном (страницы остаются самодостаточными)
    .replace('<link rel="stylesheet" href="theme.css">', `<style>${theme}</style>`)
    .replace('/*__ENGINE__*/', () => (layoutPage ? bundleLayout() : bundleEngine()))
    .replace(
      '/*__DATA__*/null',
      () => (layoutPage ? bundleLayoutSpecs() : shopPage ? bundleShopData() : proposalPage ? bundleProposalData() : bundleData()),
    )
    .replace('/*__PALETTE__*/', () => palette)
    // «Каталог и корзина» — зеркало серверного прототипа: в него встраиваются ещё ядро
    // проверки макетов (с автоматом сценария), код каталога/поиска бэкенда, правила
    // цены нанесения и условия доработки. В остальных шаблонах этих меток нет.
    .replace('/*__LAYOUT__*/', () => bundleLayout())
    .replace('/*__PRESETS__*/null', () => bundleLayoutSpecs())
    .replace('/*__CATALOG_FALLBACK__*/', () => bundleCatalogFallback())
    .replace('/*__IMPRINT__*/', () => bundleImprintRules())
    .replace('/*__PRICED_LINE__*/', () => inlineModule(join(root, 'frontend/lib/priced-line.js')))
    .replace('/*__TERMS__*/null', () => bundleRevisionTerms())
    // «Коммерческие предложения» — то же ядро, что у бэкенда (proposal/src), и общие браузерные
    // модули: rich-редактор и счётчик просмотров.
    .replace('/*__PROPOSAL__*/', () => bundleProposal())
    .replace('/*__RICH_EDITOR__*/', () => bundleRichEditor())
    .replace('/*__KP_ANALYTICS__*/', () => bundleKpAnalytics())
    // В браузере нет загрузчика с диска — индекс условий строится на встроенных данных
    // (для страницы макетов замена просто не находит строку и ничего не меняет).
    .replace('terms: DATA.terms', 'terms: DATA.terms, index: buildTermIndex(DATA.terms)');
  checkInlineScripts(html, template);
  return html;
}

// Inline-скрипты пишутся на чистом JS (typecheck их не видит) — проверяем синтаксис при сборке,
// чтобы опечатка не дожила до браузера. Скрипты со src не трогаем: их нет, всё встраивается.
// new Function не годится: тело-блок «{ ... }» (паттерн витрины) он парсит как выражение — vm.Script честнее.
function checkInlineScripts(html: string, template: string): void {
  for (const code of html.match(/<script>[\s\S]*?<\/script>/g) ?? []) {
    const body = code.slice('<script>'.length, -'<\/script>'.length);
    try {
      new vm.Script(body, { filename: `${template} (inline script)` });
    } catch (e) {
      throw new Error(`Синтаксическая ошибка в inline-скрипте ${template}: ${(e as Error).message}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(join(root, 'dist'), { recursive: true });
  for (const [name, template] of [
    ['index.html', 'index.html'], // витрина расчёта
    ['admin.html', 'admin.html'], // админка акций
    ['presets.html', 'presets.html'], // пресеты механик
    ['promo-edit.html', 'promo-edit.html'], // настройка акции
    ['layout.html', 'layout.html'], // проверка макета нанесения
    ['layout-admin.html', 'layout-admin.html'], // админка пресетов техтребований (модуль проверки макетов)
    ['cart-demo.html', 'cart-demo.html'], // демо сценария корзины с макетами (всё в браузере)
    ['catalog.html', 'catalog.html'], // каталог с поиском и корзиной покупателя (данные прототипа)
    ['proposal.html', 'proposal.html'], // конструктор КП: список, редактор и публичная страница (ядро proposal/src)
  ]) {
    const html = buildPage(template);
    writeFileSync(join(root, 'dist', name), html);
    console.log(`dist/${name} — ${(html.length / 1024).toFixed(1)} КБ`);
  }
}
