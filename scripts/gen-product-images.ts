// Синтетические иллюстрации товаров прототипа: 40 плоских векторных рисунков (по одному на
// артикул P-001..P-040 из seed/prototype-products.json). Реальные фото в публичный репозиторий
// класть нельзя — рисунки вымышленные, в единой системе: мягкая тень, два тона, блик, без контура.
//
//   node scripts/gen-product-images.ts          → seed/prototype-images.json (sku → SVG)
//   node scripts/gen-product-images.ts --png    → ещё и seed/product-png/<sku>.png (800×800)
//
// SVG идут на страницу (чёткие на любом экране) и в печать PDF; PNG — в Word, куда SVG не встраивается.
// Сервер берёт PNG из этого каталога, статическая страница растрирует тот же SVG в canvas при экспорте.
// PNG рендерит Quick Look macOS (qlmanage); на другой системе файлы уже лежат в репозитории,
// CI ничего не генерирует.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// ---- палитра материалов ----
const C = {
  leather: '#b5651d', leatherDark: '#8f4d13', leatherLight: '#d68a45',
  steel: '#b8c2cf', steelDark: '#8d99a8', steelLight: '#dde3ea',
  ink: '#2f3742', inkDark: '#1f252c', inkLight: '#4a5462',
  wood: '#c98b4b', woodDark: '#a26a32',
  blue: '#3f6fb5', blueDark: '#2d5389', blueLight: '#6f9bd1',
  green: '#4c9a6a', greenDark: '#377a51', greenLight: '#74c090',
  red: '#d24b4b', redDark: '#a83636', redLight: '#e46a6a',
  paper: '#f7f4ec', paperDark: '#c9c0ad', paperEdge: '#e6e0d2', page: '#f1ead9',
  gold: '#e0b04b', goldDark: '#b98a2d', goldLight: '#f2d27a',
  glass: '#dfe8f0', shadow: '#dfe4ec', white: '#ffffff', pink: '#f0a3c0', pinkDark: '#d97ba3',
  brown: '#8f4d13', brownDark: '#6f3c0e', coffee: '#5a3a22', coffeeLight: '#6f4a2e', honey: '#e0a53c', honeyDark: '#c78a25',
};

const rect = (x: number, y: number, w: number, h: number, fill: string, rx = 0, extra = ''): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;
const circ = (cx: number, cy: number, r: number, fill: string, extra = ''): string => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;
const ell = (cx: number, cy: number, rx: number, ry: number, fill: string, extra = ''): string =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;
const path = (d: string, fill: string, extra = ''): string => `<path d="${d}" fill="${fill}"${extra ? ` ${extra}` : ''}/>`;
const ln = (x1: number, y1: number, x2: number, y2: number, stroke: string, w = 6, extra = ''): string =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round"${extra ? ` ${extra}` : ''}/>`;
const outlined = (stroke: string, w = 8): string => `stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round"`;
// Контур без заливки: fill задаёт сам вызов ('none'), иначе атрибут дублируется — и Chromium,
// в отличие от WebKit, такой SVG не читает.
const stroked = (stroke: string, w: number): string => `stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
const rot = (deg: number, inner: string, cx = 400, cy = 400): string => `<g transform="rotate(${deg} ${cx} ${cy})">${inner}</g>`;

const shadow = ell(400, 648, 200, 24, C.shadow);

// ---- рисунки: по функции на артикул, координаты в поле 800×800 ----
const art: Record<string, () => string> = {
  'P-001': () => // ежедневник кожаный
    rect(250, 190, 300, 430, C.leatherDark, 22) + rect(304, 190, 246, 430, C.leather, 22) +
    rect(540, 214, 22, 382, C.page, 8) + rect(500, 190, 16, 430, C.inkDark, 8) +
    path('M440 196 l0 150 l16 -22 l16 22 l0 -150 z', C.red) + rect(340, 470, 120, 8, C.leatherLight, 4),
  'P-002': () => // термокружка
    path('M290 250 h220 l-18 360 a30 30 0 0 1 -30 28 h-124 a30 30 0 0 1 -30 -28 z', C.steel, outlined(C.steelDark)) +
    rect(312, 268, 54, 330, C.steelLight, 27) + rect(276, 206, 248, 54, C.ink, 18) + rect(330, 176, 140, 40, C.inkDark, 14) +
    ell(400, 186, 22, 8, C.inkLight),
  'P-003': () => // флешка
    rect(200, 330, 260, 140, C.ink, 24) + rect(460, 362, 150, 76, C.steel, 8, outlined(C.steelDark)) +
    rect(500, 384, 22, 32, C.white, 4) + rect(560, 384, 22, 32, C.white, 4) + circ(250, 400, 18, C.red) + rect(290, 360, 130, 10, C.inkLight, 5),
  'P-004': () => // ручка шариковая
    rot(-40, rect(370, 150, 60, 380, C.inkDark, 18) + rect(370, 150, 60, 110, C.steel, 18) + path('M384 530 h32 l-16 70 z', C.steel, outlined(C.steelDark)) +
      rect(384, 270, 12, 240, C.inkLight, 6) + rect(408, 160, 10, 110, C.steelLight, 5)),
  'P-005': () => // зонт
    path('M170 400 Q400 130 630 400 Q580 370 535 400 Q467 370 400 400 Q333 370 265 400 Q220 370 170 400 z', C.red, outlined(C.redDark)) +
    path('M400 400 Q400 220 400 160', 'none', stroked(C.redDark, 6)) + path('M285 400 Q330 250 400 160', 'none', stroked(C.redDark, 6)) +
    path('M515 400 Q470 250 400 160', 'none', stroked(C.redDark, 6)) + rect(394, 400, 12, 200, C.ink, 6) +
    path('M400 600 q0 60 -60 60 q-40 0 -40 -40', 'none', stroked(C.ink, 14)) + path('M400 160 l-14 -30 h28 z', C.ink),
  'P-006': () => // рюкзак
    path('M350 200 Q400 140 450 200', 'none', stroked(C.inkDark, 16)) +
    path('M270 300 Q270 200 400 200 Q530 200 530 300 V560 a40 40 0 0 1 -40 40 H310 a40 40 0 0 1 -40 -40 z', C.blue, outlined(C.blueDark)) +
    rect(320, 420, 160, 130, C.blueDark, 26) + rect(345, 470, 110, 8, C.steelLight, 4) + path('M300 330 q100 -40 200 0', 'none', stroked(C.blueDark, 8)),
  'P-007': () => // пауэрбанк
    rect(230, 300, 340, 200, C.ink, 40) + [300, 344, 388, 432].map((x) => circ(x, 360, 11, C.greenLight)).join('') +
    path('M500 350 l-34 56 h26 l-12 46 l42 -62 h-26 z', C.gold) + rect(300, 420, 90, 12, C.inkLight, 6),
  'P-008': () => // набор для пикника
    path('M300 360 Q400 220 500 360', 'none', stroked(C.brown, 18)) +
    path('M220 360 h360 l-30 220 a30 30 0 0 1 -30 26 H280 a30 30 0 0 1 -30 -26 z', C.wood, outlined(C.woodDark)) +
    [420, 480, 540].map((y) => ln(226, y, 574, y, C.woodDark, 5)).join('') + [320, 400, 480].map((x) => ln(x, 368, x - 6, 596, C.woodDark, 5)).join('') +
    rect(210, 344, 380, 32, C.woodDark, 14),
  'P-009': () => // плед
    rect(210, 430, 380, 70, C.green, 34) + rect(230, 360, 340, 70, C.greenDark, 34) + rect(250, 290, 300, 70, C.greenLight, 34) +
    [0, 1, 2, 3, 4].map((i) => ln(592, 444 + i * 12, 626, 444 + i * 12, C.greenDark, 5)).join(''),
  'P-010': () => // часы настенные
    circ(400, 400, 210, C.paper, outlined(C.ink, 14)) +
    Array.from({ length: 12 }, (_, i) => { const a = (i * Math.PI) / 6; return ln(400 + 180 * Math.sin(a), 400 - 180 * Math.cos(a), 400 + 150 * Math.sin(a), 400 - 150 * Math.cos(a), C.ink, i % 3 === 0 ? 10 : 5); }).join('') +
    ln(400, 400, 400, 270, C.ink, 12) + ln(400, 400, 496, 436, C.ink, 9) + circ(400, 400, 14, C.red),
  'P-011': () => // кружка керамическая
    path('M540 340 q90 0 90 90 q0 90 -90 90', 'none', stroked(C.paperDark, 24)) +
    path('M260 300 h280 v230 a40 40 0 0 1 -40 40 H300 a40 40 0 0 1 -40 -40 z', C.paper, outlined(C.paperDark)) +
    ell(400, 300, 140, 22, C.paperEdge) + ell(400, 300, 118, 14, C.brown) + rect(300, 400, 200, 14, C.blue, 7),
  'P-012': () => // блокнот А5 на спирали
    rect(268, 220, 272, 380, C.green, 18, outlined(C.greenDark)) + rect(508, 236, 16, 348, C.page, 6) + rect(330, 330, 140, 90, C.paper, 12) +
    [250, 290, 330, 370, 410, 450, 490, 530, 570].map((y) => path(`M290 ${y} h-36 a18 18 0 0 1 0 -36 h36`, 'none', stroked(C.steelDark, 9))).join(''),
  'P-013': () => // мультитул
    rot(-30, path('M355 310 l-22 -96 l52 42 h30 l52 -42 l-22 96 z', C.steel, outlined(C.ink)) + rect(340, 300, 120, 300, C.steelDark, 30) +
      ln(400, 320, 400, 580, C.inkLight, 6) + circ(400, 350, 9, C.ink) + circ(400, 540, 9, C.ink)),
  'P-014': () => // термос
    rect(296, 176, 208, 76, C.blueDark, 28) + rect(300, 240, 200, 380, C.blue, 44) + rect(322, 262, 36, 330, C.blueLight, 18) + rect(300, 440, 200, 26, C.steelLight, 13),
  'P-015': () => // колонка
    rect(240, 230, 320, 340, C.ink, 48) + circ(400, 330, 96, C.inkDark) +
    [-56, -28, 0, 28, 56].flatMap((dy) => [-56, -28, 0, 28, 56].map((dx) => (dx * dx + dy * dy <= 56 * 56 ? circ(400 + dx, 330 + dy, 7, C.inkLight) : ''))).join('') +
    [340, 400, 460].map((x) => circ(x, 500, 14, C.steel)).join('') + circ(520, 262, 8, C.greenLight),
  'P-016': () => // кошелёк
    path('M230 350 h340 a30 30 0 0 1 30 30 v140 a30 30 0 0 1 -30 30 H260 a30 30 0 0 1 -30 -30 z', C.leather, outlined(C.leatherDark)) +
    path('M230 350 v-0 h340 a30 30 0 0 1 30 30 v50 H230 z', C.leatherDark) + ln(262, 372, 538, 372, C.leatherLight, 4, 'stroke-dasharray="10 10"') +
    rect(300, 470, 120, 36, C.leatherDark, 10) + circ(540, 424, 12, C.gold),
  'P-017': () => // визитница
    rot(-8, rect(280, 250, 240, 150, C.steelLight, 14) + rect(292, 262, 240, 150, C.gold, 14) + rect(268, 330, 264, 180, C.steelDark, 20, outlined(C.ink)) + ln(300, 372, 500, 372, C.inkLight, 5)),
  'P-018': () => // спортивная бутылка
    path('M372 240 q28 -50 56 0', 'none', stroked(C.ink, 12)) + rect(352, 238, 96, 58, C.ink, 14) +
    path('M310 290 h180 v300 a40 40 0 0 1 -40 40 h-100 a40 40 0 0 1 -40 -40 z', C.greenLight, outlined(C.greenDark)) +
    rect(330, 310, 22, 260, C.white, 11, 'opacity=".55"') + [380, 430, 480].map((y) => ln(440, y, 470, y, C.greenDark, 5)).join(''),
  'P-019': () => // фонарик
    rot(-35, rect(290, 380, 220, 80, C.ink, 30) + path('M510 356 h60 a20 20 0 0 1 20 20 v108 a20 20 0 0 1 -20 20 h-60 z', C.inkDark) +
      rect(560, 372, 18, 96, C.gold, 6) + ln(612, 420, 690, 350, C.gold, 10) + ln(618, 420, 706, 420, C.gold, 10) + ln(612, 420, 690, 490, C.gold, 10) + circ(400, 380, 14, C.greenLight)),
  'P-020': () => // ланчбокс
    rect(220, 330, 360, 230, C.blue, 34) + rect(206, 296, 388, 60, C.blueDark, 26) + rect(372, 290, 56, 70, C.steelLight, 14) + ln(400, 370, 400, 540, C.blueDark, 8),
  'P-021': () => // зажигалка
    rect(320, 270, 160, 330, C.red, 26) + rect(320, 236, 160, 50, C.steel, 14) + circ(360, 236, 18, C.steelDark) +
    path('M400 220 q-40 -70 0 -120 q40 50 0 120 z', C.gold) + path('M400 220 q-18 -40 0 -70 q18 30 0 70 z', C.goldLight),
  'P-022': () => // бокалы
    path('M290 240 h130 v70 a65 78 0 0 1 -130 0 z', C.glass, outlined(C.steelDark)) + ell(355, 330, 56, 18, C.redDark) +
    rect(350, 400, 10, 120, C.steelDark, 5) + ell(355, 540, 60, 14, C.steelDark) +
    path('M420 270 h130 v70 a65 78 0 0 1 -130 0 z', C.glass, outlined(C.steelDark)) + ell(485, 360, 56, 18, C.redDark) +
    rect(480, 430, 10, 120, C.steelDark, 5) + ell(485, 570, 60, 14, C.steelDark),
  'P-023': () => // свеча
    rect(290, 330, 220, 250, C.glass, 28, outlined(C.steelDark)) + rect(304, 420, 192, 146, C.paper, 20) + ln(400, 420, 400, 384, C.ink, 6) +
    path('M400 380 q-26 -50 0 -90 q26 40 0 90 z', C.gold) + path('M400 380 q-12 -30 0 -54 q12 24 0 54 z', '#f9e3a1'),
  'P-024': () => // полотенце
    path('M200 330 h300 a100 100 0 0 1 0 200 h-300 a100 100 0 0 1 0 -200 z', C.red, outlined(C.redDark)) + ln(260, 350, 260, 510, C.redDark, 6) +
    ln(330, 350, 330, 510, C.redDark, 6) + circ(500, 430, 86, C.redLight) + circ(500, 430, 56, C.red) + circ(500, 430, 28, C.redLight),
  'P-025': () => // чемодан
    path('M340 270 v-30 a30 30 0 0 1 30 -30 h60 a30 30 0 0 1 30 30 v30', 'none', stroked(C.inkDark, 16)) + rect(230, 270, 340, 320, C.ink, 36) +
    [320, 400, 480].map((x) => ln(x, 300, x, 560, C.inkLight, 8)).join('') + circ(290, 612, 24, C.inkDark) + circ(510, 612, 24, C.inkDark) +
    rect(536, 330, 40, 56, C.gold, 8),
  'P-026': () => // кепка
    path('M230 420 a170 150 0 0 1 340 0 z', C.blue, outlined(C.blueDark)) + path('M400 420 q150 -10 232 42 q-112 30 -232 -12 z', C.blueDark) +
    path('M400 270 v150 M330 290 q-20 60 -30 130 M470 290 q20 60 30 130', 'none', stroked(C.blueDark, 6)) + circ(400, 276, 14, C.blueDark),
  'P-027': () => // футболка
    path('M300 230 l-90 70 l40 80 l50 -30 v250 h200 v-250 l50 30 l40 -80 l-90 -70 q-50 44 -100 0 z', C.paper, outlined(C.paperDark)) +
    path('M350 230 q50 44 100 0', 'none', stroked(C.paperDark, 6)),
  'P-028': () => // худи
    path('M300 230 l-90 70 l40 80 l50 -30 v250 h200 v-250 l50 30 l40 -80 l-90 -70 q-50 44 -100 0 z', C.green, outlined(C.greenDark)) +
    path('M340 236 q60 96 120 0 q-8 76 -60 76 q-52 0 -60 -76 z', C.greenDark) + path('M330 470 h140 l-20 80 h-100 z', C.greenDark) +
    ln(380, 312, 374, 380, C.paper, 6) + ln(420, 312, 426, 380, C.paper, 6),
  'P-029': () => // кубок
    path('M300 300 q-80 -10 -70 -90 M500 300 q80 -10 70 -90', 'none', stroked(C.goldDark, 16)) +
    path('M290 220 h220 v100 a110 110 0 0 1 -220 0 z', C.gold, outlined(C.goldDark)) + rect(384, 418, 32, 90, C.goldDark, 10) + rect(320, 508, 160, 40, C.ink, 12) +
    path('M320 240 v80 a40 40 0 0 0 40 40', 'none', stroked(C.goldLight, 8)),
  'P-030': () => // медаль
    path('M320 170 l80 140 l80 -140 h-40 l-40 80 l-40 -80 z', C.red) + circ(400, 400, 130, C.gold, outlined(C.goldDark, 10)) +
    circ(400, 400, 96, 'none', stroked(C.goldDark, 6)) + path('M400 340 l18 38 l42 6 l-30 30 l7 42 l-37 -20 l-37 20 l7 -42 l-30 -30 l42 -6 z', C.goldDark),
  'P-031': () => // бейдж
    rect(380, 214, 40, 60, C.steelDark, 10) + rect(250, 260, 300, 200, C.paper, 22, outlined(C.steelDark, 8)) + rect(286, 300, 80, 80, C.steelLight, 10) +
    rect(390, 310, 130, 16, C.steelDark, 8) + rect(390, 346, 100, 16, C.steel, 8) + rect(390, 410, 60, 12, C.red, 6),
  'P-032': () => // брелок
    circ(400, 280, 70, 'none', stroked(C.steelDark, 18)) + rect(388, 336, 24, 50, C.steelDark, 8) + rect(350, 376, 100, 190, C.leather, 30, outlined(C.leatherDark)) +
    circ(400, 416, 16, C.page) + rect(376, 470, 48, 8, C.leatherLight, 4),
  'P-033': () => // антистресс
    path('M400 190 q130 0 170 120 q40 120 -40 196 q-80 76 -210 44 q-130 -32 -140 -162 q-10 -130 96 -174 q54 -24 124 -24 z', C.pink, outlined(C.pinkDark)) +
    ell(330, 300, 54, 32, '#fbd0e0') + ln(250, 460, 300, 480, C.pinkDark, 8) + ln(520, 480, 560, 450, C.pinkDark, 8),
  'P-034': () => // набор для сыра
    path('M200 470 l300 -120 l60 120 v40 h-360 z', C.goldLight, outlined(C.goldDark)) + circ(300, 440, 18, C.gold) + circ(380, 480, 24, C.gold) + circ(470, 430, 14, C.gold) +
    rot(8, path('M560 200 l20 220 l-40 0 z', C.steel, outlined(C.steelDark)) + rect(532, 420, 36, 130, C.ink, 12)),
  'P-035': () => // винный набор (штопор)
    rect(340, 200, 120, 60, C.ink, 30) + rect(380, 258, 40, 200, C.steelDark, 10) + path('M400 458 q42 22 0 44 q-42 22 0 44 q42 22 0 44', 'none', stroked(C.steel, 12)),
  'P-036': () => // чайный набор
    ell(400, 520, 190, 26, C.paperEdge) + path('M530 350 q80 0 80 70 q0 70 -80 70', 'none', stroked(C.paperDark, 20)) +
    path('M270 330 h260 v120 a60 60 0 0 1 -60 60 h-140 a60 60 0 0 1 -60 -60 z', C.paper, outlined(C.paperDark)) + ell(400, 330, 130, 22, C.paperEdge) +
    ell(400, 330, 108, 14, C.brown) + path('M400 330 q40 40 60 70', 'none', stroked(C.paper, 5)) + rect(446, 396, 56, 44, C.red, 8) +
    path('M360 290 q20 -30 0 -60 M440 290 q-20 -30 0 -60', 'none', stroked(C.steel, 8)),
  'P-037': () => // кофейный набор
    path('M280 250 h240 v330 a20 20 0 0 1 -20 20 h-200 a20 20 0 0 1 -20 -20 z', C.brown) + rect(280, 236, 240, 30, C.brownDark, 10) +
    rect(320, 340, 160, 120, C.paper, 16) + ell(400, 400, 34, 50, C.ink) + path('M400 356 q22 44 0 88', 'none', stroked(C.brown, 6)),
  'P-038': () => // шоколад
    rot(-8, rect(230, 250, 340, 300, C.coffee, 18) + [0, 1, 2, 3].flatMap((r) => [0, 1, 2, 3].map((c) => rect(248 + c * 80, 268 + r * 68, 64, 52, C.coffeeLight, 10))).join('') + rect(340, 250, 120, 300, C.red)),
  'P-039': () => // мёд
    path('M300 320 h200 v240 a30 30 0 0 1 -30 30 h-140 a30 30 0 0 1 -30 -30 z', C.honey, outlined(C.honeyDark)) + rect(292, 286, 216, 46, C.ink, 18) +
    rect(330, 420, 140, 90, C.paper, 14) + rot(-30, rect(470, 180, 18, 150, C.wood, 6) + ell(479, 350, 44, 20, C.wood) + ell(479, 366, 34, 14, C.woodDark)),
  'P-040': () => // варенье
    rect(300, 300, 200, 270, C.red, 34, outlined(C.steelDark)) + rect(290, 270, 220, 56, C.gold, 20, outlined(C.goldDark)) + rect(330, 400, 140, 100, C.paper, 14) +
    circ(375, 450, 20, C.redDark) + circ(420, 440, 20, C.redDark) + circ(398, 478, 20, C.redDark),
};

const wrap = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800">${shadow}${inner}</svg>`;

const products: Array<{ sku: string }> = JSON.parse(readFileSync(join(root, 'seed/prototype-products.json'), 'utf8'));
const missing = products.filter((p) => !art[p.sku]);
if (missing.length) throw new Error('Нет рисунка для артикулов: ' + missing.map((p) => p.sku).join(', '));

const svgs = Object.fromEntries(products.map((p) => [p.sku, wrap(art[p.sku]())]));
writeFileSync(join(root, 'seed/prototype-images.json'), JSON.stringify(svgs, null, 0) + '\n');
console.log(`seed/prototype-images.json — ${products.length} рисунков, ${(JSON.stringify(svgs).length / 1024).toFixed(1)} КБ`);

if (process.argv.includes('--png')) {
  const tmp = mkdtempSync(join(tmpdir(), 'gifts-images-'));
  for (const p of products) writeFileSync(join(tmp, `${p.sku}.svg`), svgs[p.sku]);
  const res = spawnSync('qlmanage', ['-t', '-s', '800', '-o', tmp, ...products.map((p) => join(tmp, `${p.sku}.svg`))], { stdio: 'inherit' });
  if (res.status !== 0) throw new Error('qlmanage не смог отрисовать PNG');
  const out = join(root, 'seed/product-png');
  mkdirSync(out, { recursive: true });
  for (const p of products) copyFileSync(join(tmp, `${p.sku}.svg.png`), join(out, `${p.sku}.png`));
  console.log(`seed/product-png — ${products.length} файлов, ${(products.reduce((n, p) => n + statSync(join(out, `${p.sku}.png`)).size, 0) / 1024).toFixed(0)} КБ`);
  rmSync(tmp, { recursive: true, force: true });
}
