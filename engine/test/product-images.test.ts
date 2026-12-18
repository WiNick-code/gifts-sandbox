// Синтетические иллюстрации товаров: у каждого артикула прототипа есть SVG для страницы и PNG
// для Word; формат и размеры ядро определяет по байтам, а не по расширению.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { imageKind, imageSize } from '../../proposal/src/image.ts';

const root = new URL('../..', import.meta.url).pathname;
const products: Array<{ sku: string }> = JSON.parse(readFileSync(join(root, 'seed/prototype-products.json'), 'utf8'));
const svgs: Record<string, string> = JSON.parse(readFileSync(join(root, 'seed/prototype-images.json'), 'utf8'));

// Стек открытых тегов: возвращаем первую несостыковку или null, если всё сходится.
function unbalanced(xml: string): string | null {
  const stack: string[] = [];
  for (const m of xml.matchAll(/<(\/?)([a-zA-Z][\w:-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    if (m[1]) {
      const top = stack.pop();
      if (top !== m[2]) return `</${m[2]}> закрывает <${top}>`;
    } else if (!m[0].endsWith('/>')) stack.push(m[2]);
  }
  return stack.length ? `не закрыт <${stack[stack.length - 1]}>` : null;
}

// Повтор атрибута в одном теге — негодный XML: WebKit такое прощает, Chromium не показывает рисунок.
function duplicateAttribute(xml: string): string | null {
  for (const tag of xml.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    const names = [...tag.matchAll(/\s([a-zA-Z][\w:-]*)=/g)].map((m) => m[1]);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) return `${tag.slice(0, 40)}: атрибут ${dup} повторяется`;
  }
  return null;
}

test('у каждого товара прототипа есть иллюстрация — SVG в реестре и PNG в каталоге', () => {
  assert.ok(products.length > 0, 'каталог прототипа пуст');
  assert.deepEqual(Object.keys(svgs).sort(), products.map((p) => p.sku).sort(), 'состав реестра не совпадает с каталогом');
  for (const p of products) {
    assert.ok(existsSync(join(root, 'seed/product-png', `${p.sku}.png`)), `${p.sku}: нет PNG`);
  }
  // SVG лёгкие: в реестр не должно попасть растровое содержимое
  assert.ok(Buffer.byteLength(JSON.stringify(svgs)) < 120_000, 'реестр SVG подозрительно тяжёлый');
});

test('SVG: связный документ 800×800 из фигур — без скриптов, обработчиков и внешних ссылок', () => {
  for (const p of products) {
    const svg = svgs[p.sku];
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), `${p.sku}: корень не svg или без пространства имён`);
    assert.ok(svg.includes('viewBox="0 0 800 800"') && svg.endsWith('</svg>'), `${p.sku}: нет viewBox или закрытия`);
    assert.equal(unbalanced(svg), null, `${p.sku}: ${unbalanced(svg)}`);
    assert.equal(duplicateAttribute(svg), null, `${p.sku}: ${duplicateAttribute(svg)}`);
    assert.equal(
      /<script|\bon[a-z]+=|<foreignObject|<image|<use|href="(?!http:\/\/www\.w3\.org)/i.test(svg),
      false,
      `${p.sku}: недопустимый элемент`,
    );
    const bytes = new TextEncoder().encode(svg);
    assert.equal(imageKind(bytes), 'svg', `${p.sku}: ядро не распознало SVG`);
    assert.deepEqual(imageSize(bytes, 'svg'), { width: 800, height: 800 }, `${p.sku}: размеры`);
  }
});

test('PNG: ядро распознаёт формат и размеры по байтам', () => {
  for (const p of products) {
    const bytes = new Uint8Array(readFileSync(join(root, 'seed/product-png', `${p.sku}.png`)));
    assert.equal(imageKind(bytes), 'png', `${p.sku}: не PNG`);
    assert.deepEqual(imageSize(bytes, 'png'), { width: 800, height: 800 }, `${p.sku}: размеры`);
    assert.ok(bytes.length > 1000 && bytes.length < 200_000, `${p.sku}: подозрительный размер ${bytes.length}`);
  }
});
