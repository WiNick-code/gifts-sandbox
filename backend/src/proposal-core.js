// Ядро конструктора КП внутри бэкенда — тот же код, что встроен в статическую страницу
// (proposal/src): черновик → правки → итог → публикация → гейт → события. Node 22 исполняет
// TypeScript ядра напрямую (require, как движок условий в engine.js).
//
// Цена нанесения — единственная копия правил калькулятора (frontend/lib/imprint-rules.js):
// там ESM-синтаксис в .js без «type», в CommonJS модуль грузится из data:-URL — тем же
// способом, что в тестах движка. SVG-иллюстрации товаров — из seed/prototype-images.json,
// PNG для Word — из seed/product-png/<sku>.png (их кладёт scripts/gen-product-images.ts).

const fs = require('fs');
const path = require('path');

const SKU = /^[A-Za-z0-9_-]{1,40}$/; // артикул попадает в путь файла PNG — только безопасные символы

function makeProposalCore(root) {
  const core = require(path.join(root, 'proposal/src/index.ts'));
  const rulesSource = fs.readFileSync(path.join(root, 'frontend/lib/imprint-rules.js'), 'utf8');
  const rules = import('data:text/javascript;base64,' + Buffer.from(rulesSource, 'utf8').toString('base64'));
  const images = JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-images.json'), 'utf8'));

  return {
    core,
    rules,
    // Картинки из карточки товара: SVG целиком как data:-URI — снимок самодостаточен
    imagesBySku(products, sku) {
      const svg = images[sku];
      if (!svg) return [];
      return [{ ref: `catalog:${sku}:1`, source: 'catalog', mime: 'image/svg+xml', dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`, alt: products.get(sku)?.name ?? '', sku }];
    },
    // Word не встраивает SVG: иллюстрацию каталога заменяем готовым PNG того же рисунка
    async rasterize(image) {
      if (image?.source !== 'catalog' || typeof image.sku !== 'string' || !SKU.test(image.sku)) return null;
      try {
        return { bytes: new Uint8Array(fs.readFileSync(path.join(root, 'seed/product-png', `${image.sku}.png`))), mime: 'image/png' };
      } catch {
        return null;
      }
    },
  };
}

module.exports = { makeProposalCore };
