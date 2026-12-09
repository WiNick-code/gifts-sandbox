// Сборка страницы админки пресетов: ядро проверки (layout/) и предустановленные пресеты
// встраиваются в самодостаточный HTML. В отличие от build-web.ts не собирает витрину
// движка — используется там, где нужна только админка (образ Docker модуля).
//   node scripts/build-admin.ts  →  dist/layout-admin.html
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));

// Порядок важен: модуль идёт после тех, от кого зависит. Файлы только с типами не нужны.
const MODULES = ['pdf', 'analyze', 'issues', 'params', 'preset', 'check'];

export function bundleLayout(): string {
  return MODULES.map((m) => {
    const src = readFileSync(join(root, 'layout/src', `${m}.ts`), 'utf8');
    const js = stripTypeScriptTypes(src, { mode: 'strip' })
      .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
      .replace(/^export (?=(async )?function|const|let|class)/gm, '');
    if (/^\s*(import|export)\s/m.test(js)) throw new Error(`Не удалось развернуть модуль layout/${m}.ts`);
    return `// ---- layout/${m}.ts ----\n${js.trim()}\n`;
  }).join('\n');
}

export function bundleLayoutSpecs(): string {
  const seed = JSON.parse(readFileSync(join(root, 'seed/layout-presets.json'), 'utf8'));
  return JSON.stringify({ presets: seed.presets }).replace(/</g, '\\u003c');
}

export function buildAdminPage(): string {
  const tpl = readFileSync(join(root, 'web/layout-admin.html'), 'utf8');
  for (const mark of ['/*__ENGINE__*/', '/*__DATA__*/null', '/*__PALETTE__*/']) {
    if (!tpl.includes(mark)) throw new Error(`В шаблоне web/layout-admin.html нет метки сборки ${mark}`);
  }
  const theme = readFileSync(join(root, 'web/theme.css'), 'utf8');
  const palette = readFileSync(join(root, 'web/palette.js'), 'utf8');
  const html = tpl
    .replace('<link rel="stylesheet" href="theme.css">', `<style>${theme}</style>`)
    .replace('/*__ENGINE__*/', () => bundleLayout())
    .replace('/*__DATA__*/null', () => bundleLayoutSpecs())
    .replace('/*__PALETTE__*/', () => palette);
  checkInlineScripts(html);
  return html;
}

// Inline-скрипты пишутся на чистом JS (typecheck их не видит) — проверяем синтаксис при сборке.
// Код только разбирается парсером Node и не исполняется; new Function не годится:
// тело-блок «{ ... }» он парсит как выражение.
function checkInlineScripts(html: string): void {
  for (const code of html.match(/<script>[\s\S]*?<\/script>/g) ?? []) {
    const body = code.slice('<script>'.length, -'<\/script>'.length);
    try {
      stripTypeScriptTypes(body, { mode: 'strip' });
    } catch (e) {
      throw new Error(`Синтаксическая ошибка в inline-скрипте админки: ${(e as Error).message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(join(root, 'dist'), { recursive: true });
  const html = buildAdminPage();
  writeFileSync(join(root, 'dist', 'layout-admin.html'), html);
  console.log(`dist/layout-admin.html — ${(html.length / 1024).toFixed(1)} КБ`);
}
