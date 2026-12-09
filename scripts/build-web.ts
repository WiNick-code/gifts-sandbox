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

// Порядок важен: модуль идёт после тех, от кого зависит. Файлы только с типами не нужны.
const MODULES = ['money', 'terms', 'price', 'order', 'validate'];

export function bundleEngine(): string {
  return MODULES.map((m) => {
    const src = readFileSync(join(root, 'engine/src', `${m}.ts`), 'utf8');
    const js = stripTypeScriptTypes(src, { mode: 'strip' })
      .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
      .replace(/^export (?=(async )?function|const|let|class)/gm, '');
    if (/^\s*(import|export)\s/m.test(js)) throw new Error(`Не удалось развернуть модуль ${m}.ts`);
    return `// ---- ${m}.ts ----\n${js.trim()}\n`;
  }).join('\n');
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
  return LAYOUT_MODULES.map((m) => {
    const src = readFileSync(join(root, 'layout/src', `${m}.ts`), 'utf8');
    const js = stripTypeScriptTypes(src, { mode: 'strip' })
      .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
      .replace(/^export (?=(async )?function|const|let|class)/gm, '');
    if (/^\s*(import|export)\s/m.test(js)) throw new Error(`Не удалось развернуть модуль layout/${m}.ts`);
    return `// ---- layout/${m}.ts ----\n${js.trim()}\n`;
  }).join('\n');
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
  const theme = readFileSync(join(root, 'web/theme.css'), 'utf8');
  const palette = readFileSync(join(root, 'web/palette.js'), 'utf8');
  const html = tpl
    // CSS-палитра: отдельный файл при сборке становится инлайном (страницы остаются самодостаточными)
    .replace('<link rel="stylesheet" href="theme.css">', `<style>${theme}</style>`)
    .replace('/*__ENGINE__*/', () => (layoutPage ? bundleLayout() : bundleEngine()))
    .replace('/*__DATA__*/null', () => (layoutPage ? bundleLayoutSpecs() : shopPage ? bundleShopData() : bundleData()))
    .replace('/*__PALETTE__*/', () => palette)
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
  ]) {
    const html = buildPage(template);
    writeFileSync(join(root, 'dist', name), html);
    console.log(`dist/${name} — ${(html.length / 1024).toFixed(1)} КБ`);
  }
}
