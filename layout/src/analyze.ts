// Анализ макета: факты из PDF, с которыми работает проверка техтребований.
// Проходим контент-потоки оператор за оператором (графическое состояние, пути, текст,
// картинки, шейдинги, ExtGState) и ресурсы страниц (шрифты, цветовые пространства,
// опциональные слои в каталоге). Ничего не рендерим: высота букв — по кеглю, плотность
// растра — по заливкам, охранное поле — по границам контента; всё это оценки, и проверка
// помечает их соответствующим образом.

import type { FontFact, ImageFact, Inflate, LayoutFacts } from './types.ts';
import {
  PdfRef,
  decodeStream,
  parseDict,
  parseHexString,
  parseLiteralString,
  parseName,
  parseNumber,
  parsePdf,
  skipWs,
  toLatin1,
  WS,
  type ParseState,
  type PdfDict,
  type PdfDoc,
  type PdfStreamObject,
  type PdfValue,
} from './pdf.ts';

const PT_TO_MM = 25.4 / 72;
const MAX_FORM_DEPTH = 8;

// ---- накопители ----

interface GlobalCtx {
  fonts: Map<string, FontFact>;
  colorModels: Set<string>;
  spotNames: Set<string>;
  hasTransparency: boolean;
  hasGradients: boolean;
  minLineMm: number | null;
  minTextMm: number | null;
  minDensityPct: number | null;
  maxInkSumPct: number | null;
  minMarginMm: number | null;
  warnings: string[];
}

interface PageBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  hasContent: boolean;
}

interface FillState {
  model: string;
  spots: string[];
  comps: number[];
}

interface GState {
  ctm: number[]; // [a b c d e f]
  lw: number; // толщина линии в пользовательских единицах
  fill: FillState;
  tm: number[]; // текстовая матрица
  fontSize: number;
}

// Ресурсы текущей области (страница или форма XObject).
interface Res {
  images: Map<string, ImageFact>;
  extGState: Map<string, PdfDict>;
  xobjects: Map<string, PdfValue>;
  colorSpaces: Map<string, PdfValue>;
}

function emptyFacts(): LayoutFacts {
  return {
    ok: true,
    encrypted: false,
    pageCount: 0,
    fonts: [],
    images: [],
    colorSpaces: [],
    spotColorNames: [],
    hasTransparency: false,
    hasGradients: false,
    hasHiddenLayers: false,
    hasOptionalContent: false,
    minLineWidthMm: null,
    minTextHeightMm: null,
    minFillDensityPct: null,
    maxInkSumPct: null,
    minMarginMm: null,
    warnings: [],
  };
}

function asDict(v: PdfValue | null | undefined): PdfDict | null {
  if (v == null || typeof v !== 'object' || Array.isArray(v) || v instanceof PdfRef) return null;
  return v as PdfDict;
}

// ---- матрицы ----

function mul(m1: number[], m2: number[]): number[] {
  // m2 применяется первым, затем m1
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function apply(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function scaleX(m: number[]): number {
  return Math.hypot(m[0], m[1]);
}

function scaleY(m: number[]): number {
  return Math.hypot(m[2], m[3]);
}

const IDENTITY: number[] = [1, 0, 0, 1, 0, 0];

// ---- цветовые пространства ----

// Описывает цветовое пространство и регистрирует его использование: модели — в colorModels,
// имена плашечных цветов — в spotNames.
function describeColorSpace(v: PdfValue, doc: PdfDoc, ctx: GlobalCtx): { model: string; spots: string[] } {
  const register = (model: string, spots: string[] = []): { model: string; spots: string[] } => {
    ctx.colorModels.add(model);
    for (const s of spots) if (s) ctx.spotNames.add(s);
    return { model, spots };
  };
  if (typeof v === 'string') {
    if (v === 'CalRGB' || v === 'RGB' || v === 'DeviceRGB') return register('DeviceRGB');
    if (v === 'CalCMYK' || v === 'CMYK' || v === 'DeviceCMYK') return register('DeviceCMYK');
    if (v === 'G' || v === 'DeviceGray') return register('DeviceGray');
    if (v === 'Pattern') return register('Pattern');
    if (v === 'Lab') return register('Lab');
    return register(v);
  }
  if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'string') {
    const kind = v[0];
    if (kind === 'Separation') {
      const name = typeof v[1] === 'string' ? v[1] : '';
      return register('Separation', [name]);
    }
    if (kind === 'DeviceN') {
      const names = Array.isArray(v[1]) ? v[1].filter((n): n is string => typeof n === 'string') : [];
      return register('DeviceN', names);
    }
    if (kind === 'ICCBased') {
      const dict = asDict(doc.resolve(v[1]));
      const n = dict ? dict['N'] : null;
      if (n === 3) return register('DeviceRGB');
      if (n === 4) return register('DeviceCMYK');
      if (n === 1) return register('DeviceGray');
      return register('ICCBased');
    }
    if (kind === 'Indexed') return describeColorSpace(v[1], doc, ctx);
    if (kind === 'Pattern') return register('Pattern');
    if (kind === 'CalRGB') return register('DeviceRGB');
    if (kind === 'CalCMYK') return register('DeviceCMYK');
    if (kind === 'Lab') return register('Lab');
  }
  return { model: 'Unknown', spots: [] };
}

// Разрешает имя цветового пространства операторов cs/CS: объявленное в ресурсах или девайсное.
function resolveSpaceName(name: string, res: Res, doc: PdfDoc, ctx: GlobalCtx): FillState {
  const declared = res.colorSpaces.get(name);
  const { model, spots } =
    declared !== undefined ? describeColorSpace(declared, doc, ctx) : describeColorSpace(name, doc, ctx);
  return { model, spots, comps: [] };
}

// ---- ресурсы страницы/формы ----

function buildRes(doc: PdfDoc, resources: PdfDict | null, ctx: GlobalCtx): Res {
  const res: Res = { images: new Map(), extGState: new Map(), xobjects: new Map(), colorSpaces: new Map() };
  if (!resources) return res;

  const fonts = asDict(doc.resolve(resources['Font']));
  if (fonts) {
    for (const [, v] of Object.entries(fonts)) {
      const dict = asDict(doc.resolve(v));
      if (!dict) continue;
      const subtype = typeof dict['Subtype'] === 'string' ? dict['Subtype'] : '?';
      const name = typeof dict['BaseFont'] === 'string' ? dict['BaseFont'] : '(без имени)';
      ctx.fonts.set(name + '/' + subtype, { name, subtype });
    }
  }

  const colorSpaces = asDict(doc.resolve(resources['ColorSpace']));
  if (colorSpaces) {
    for (const [name, v] of Object.entries(colorSpaces)) res.colorSpaces.set(name, v);
  }

  const extGState = asDict(doc.resolve(resources['ExtGState']));
  if (extGState) {
    for (const [name, v] of Object.entries(extGState)) {
      const dict = asDict(doc.resolve(v));
      if (dict) res.extGState.set(name, dict);
    }
  }

  const xobjects = asDict(doc.resolve(resources['XObject']));
  if (xobjects) {
    for (const [name, v] of Object.entries(xobjects)) {
      res.xobjects.set(name, v);
      const stream = doc.streamOf(v);
      if (!stream) continue;
      const dict = stream.dict;
      if (dict['Subtype'] === 'Image') {
        const cs = describeColorSpace(dict['ColorSpace'] ?? 'DeviceGray', doc, ctx);
        const fact: ImageFact = {
          widthPx: typeof dict['Width'] === 'number' ? dict['Width'] : 0,
          heightPx: typeof dict['Height'] === 'number' ? dict['Height'] : 0,
          dpi: null,
          colorSpace: cs.model,
          hasSoftMask: dict['SMask'] != null,
        };
        if (fact.hasSoftMask) ctx.hasTransparency = true;
        res.images.set(name, fact);
      }
    }
  }
  return res;
}

function mergeRes(base: Res, overlay: Res): Res {
  return {
    images: new Map([...base.images, ...overlay.images]),
    extGState: new Map([...base.extGState, ...overlay.extGState]),
    xobjects: new Map([...base.xobjects, ...overlay.xobjects]),
    colorSpaces: new Map([...base.colorSpaces, ...overlay.colorSpaces]),
  };
}

// ---- операторы контента ----

type Operand = number | string | { name: string } | { dict: PdfDict } | Operand[];

function collectNums(ops: Operand[]): number[] {
  const out: number[] = [];
  const walk = (list: Operand[]): void => {
    for (const o of list) {
      if (typeof o === 'number') out.push(o);
      else if (Array.isArray(o)) walk(o);
    }
  };
  walk(ops);
  return out;
}

const lastNum = (ops: Operand[]): number | null => {
  const n = collectNums(ops);
  return n.length ? n[n.length - 1] : null;
};

const lastTwo = (ops: Operand[]): [number, number] | null => {
  const n = collectNums(ops);
  return n.length >= 2 ? [n[n.length - 2], n[n.length - 1]] : null;
};

const lastSix = (ops: Operand[]): number[] | null => {
  const n = collectNums(ops);
  return n.length >= 6 ? n.slice(-6) : null;
};

// Имя-операнд ищем с конца: оно стоит непосредственно перед оператором.
function findLastName(ops: Operand[]): string | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i];
    if (typeof o === 'object' && o !== null && !Array.isArray(o) && 'name' in o) {
      return (o as { name: string }).name;
    }
  }
  return null;
}

function recordDensity(fill: FillState, ctx: GlobalCtx): void {
  // «Плотность растра» — оценка по заливкам: плашечные/DeviceN краски и CMYK.
  // Нулевые компоненты — пустая (белая) заливка, её растром не считаем.
  const positive = fill.comps.filter((c) => c > 0);
  if (!positive.length) return;
  if (fill.model === 'Separation' || fill.model === 'DeviceN') {
    const d = Math.min(...positive) * 100;
    ctx.minDensityPct = ctx.minDensityPct == null ? d : Math.min(ctx.minDensityPct, d);
  } else if (fill.model === 'DeviceCMYK' && fill.comps.length >= 4) {
    const d = Math.min(...positive) * 100;
    ctx.minDensityPct = ctx.minDensityPct == null ? d : Math.min(ctx.minDensityPct, d);
    const sum = fill.comps.slice(0, 4).reduce((a, b) => a + b, 0) * 100;
    ctx.maxInkSumPct = ctx.maxInkSumPct == null ? sum : Math.max(ctx.maxInkSumPct, sum);
  }
}

function mergePoint(bbox: PageBBox, x: number, y: number): void {
  bbox.hasContent = true;
  if (x < bbox.minX) bbox.minX = x;
  if (y < bbox.minY) bbox.minY = y;
  if (x > bbox.maxX) bbox.maxX = x;
  if (y > bbox.maxY) bbox.maxY = y;
}

async function runContent(
  content: string,
  res: Res,
  ctx: GlobalCtx,
  bbox: PageBBox,
  doc: PdfDoc,
  inflate: Inflate,
  ctm0: number[],
  depth: number,
  visitedForms: Set<number>,
): Promise<void> {
  if (depth > MAX_FORM_DEPTH) return;
  const st: ParseState = { s: content, pos: 0 };
  const stack: GState[] = [];
  let gs: GState = {
    ctm: ctm0,
    lw: 1,
    fill: { model: 'DeviceGray', spots: [], comps: [0] },
    tm: [...IDENTITY],
    fontSize: 0,
  };
  let pathPts: number[][] = [];
  const operands: Operand[] = [];

  const paintFill = (): void => {
    recordDensity(gs.fill, ctx);
    for (const [x, y] of pathPts) {
      const [dx, dy] = apply(gs.ctm, x, y);
      mergePoint(bbox, dx, dy);
    }
    pathPts = [];
  };
  const paintStroke = (): void => {
    const mm = gs.lw * scaleX(gs.ctm) * PT_TO_MM;
    ctx.minLineMm = ctx.minLineMm == null ? mm : Math.min(ctx.minLineMm, mm);
    for (const [x, y] of pathPts) {
      const [dx, dy] = apply(gs.ctm, x, y);
      mergePoint(bbox, dx, dy);
    }
    pathPts = [];
  };
  const paintText = (): void => {
    if (gs.fontSize > 0) {
      const heightMm = gs.fontSize * scaleY(gs.tm) * scaleY(gs.ctm) * PT_TO_MM;
      ctx.minTextMm = ctx.minTextMm == null ? heightMm : Math.min(ctx.minTextMm, heightMm);
    }
    const [ox, oy] = apply(mul(gs.ctm, gs.tm), 0, 0);
    mergePoint(bbox, ox, oy);
  };

  const placeImage = (name: string): void => {
    const fact = res.images.get(name);
    if (fact) {
      // картинка рисуется в единичном квадрате; без матрицы размещения (cm) разрешение
      // не определить — остаётся null и проверка пометит «проверит технолог»
      const isIdentity =
        gs.ctm[0] === 1 && gs.ctm[1] === 0 && gs.ctm[2] === 0 && gs.ctm[3] === 1 && gs.ctm[4] === 0 && gs.ctm[5] === 0;
      if (!isIdentity) {
        const wPt = scaleX(gs.ctm);
        const hPt = scaleY(gs.ctm);
        if (wPt > 0 && hPt > 0 && fact.widthPx > 0 && fact.heightPx > 0) {
          const dpi = Math.min((fact.widthPx * 72) / wPt, (fact.heightPx * 72) / hPt);
          fact.dpi = fact.dpi == null ? dpi : Math.min(fact.dpi, dpi);
        }
      }
    }
    // габариты размещения — в границах контента
    for (const [cx, cy] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]) {
      const [dx, dy] = apply(gs.ctm, cx, cy);
      mergePoint(bbox, dx, dy);
    }
  };

  const placeForm = async (ref: PdfValue): Promise<void> => {
    const stream: PdfStreamObject | null = doc.streamOf(ref);
    if (!stream) return;
    const dict = stream.dict;
    const refNum = ref instanceof PdfRef ? ref.num : null;
    if (refNum != null) {
      if (visitedForms.has(refNum)) return;
      visitedForms.add(refNum);
    }
    // группа прозрачности формы
    const group = asDict(doc.resolve(dict['Group']));
    if (group && group['S'] === 'Transparency') ctx.hasTransparency = true;
    const matrix = Array.isArray(dict['Matrix'])
      ? (dict['Matrix'].filter((x): x is number => typeof x === 'number').slice(0, 6) as number[])
      : [...IDENTITY];
    const ownRes = asDict(doc.resolve(dict['Resources']));
    const inner = ownRes ? mergeRes(res, buildRes(doc, ownRes, ctx)) : res;
    const data = await decodeStream(stream, inflate, ctx.warnings);
    if (data) {
      await runContent(toLatin1(data), inner, ctx, bbox, doc, inflate, mul(gs.ctm, matrix), depth + 1, visitedForms);
    }
  };

  // ---- основной цикл токенизации ----
  while (st.pos < st.s.length) {
    const c = st.s[st.pos];
    if (WS.includes(c)) { st.pos++; continue; }
    if (c === '%') { // комментарий
      while (st.pos < st.s.length && st.s[st.pos] !== '\n' && st.s[st.pos] !== '\r') st.pos++;
      continue;
    }
    if (c === '(') { operands.push(parseLiteralString(st)); continue; }
    if (c === '<' && st.s[st.pos + 1] !== '<') { operands.push(parseHexString(st)); continue; }
    if (c === '[') {
      // массив операндов (например, у TJ) — разбираем до ']'
      st.pos++;
      const arr: Operand[] = [];
      for (;;) {
        skipWs(st);
        if (st.s[st.pos] === ']') { st.pos++; break; }
        const cc = st.s[st.pos];
        if (cc === '(') { arr.push(parseLiteralString(st)); continue; }
        if (cc === '<' && st.s[st.pos + 1] !== '<') { arr.push(parseHexString(st)); continue; }
        if (/[0-9+\-.]/.test(cc)) { arr.push(parseNumber(st)); continue; }
        st.pos++; // прочее пропускаем
      }
      operands.push(arr);
      continue;
    }
    if (c === '<<') { operands.push({ dict: parseDict(st) }); continue; }
    if (c === ']' || c === '>' || c === ')' || c === '}') { st.pos++; continue; }
    if (c === '/') { operands.push({ name: parseName(st) }); continue; }
    if (/[0-9+\-.]/.test(c)) { operands.push(parseNumber(st)); continue; }
    if (/[A-Za-z*'"]/.test(c)) {
      const start = st.pos;
      while (st.pos < st.s.length && /[A-Za-z0-9*'"]/.test(st.s[st.pos])) st.pos++;
      const op = st.s.slice(start, st.pos);
      const ops = operands.slice();
      operands.length = 0;
      try {
        switch (op) {
          case 'q':
            stack.push({
              ...gs,
              ctm: [...gs.ctm],
              tm: [...gs.tm],
              fill: { ...gs.fill, comps: [...gs.fill.comps] },
            });
            break;
          case 'Q':
            if (stack.length) gs = stack.pop() as GState;
            break;
          case 'cm': {
            const m = lastSix(ops);
            if (m) gs.ctm = mul(gs.ctm, m);
            break;
          }
          case 'w': {
            const n = lastNum(ops);
            if (n != null) gs.lw = n;
            break;
          }
          case 'g':
            gs.fill = { model: 'DeviceGray', spots: [], comps: [lastNum(ops) ?? 0] };
            break;
          case 'rg':
            gs.fill = { model: 'DeviceRGB', spots: [], comps: collectNums(ops) };
            ctx.colorModels.add('DeviceRGB');
            break;
          case 'k':
            gs.fill = { model: 'DeviceCMYK', spots: [], comps: collectNums(ops) };
            ctx.colorModels.add('DeviceCMYK');
            break;
          case 'cs': {
            const name = findLastName(ops);
            if (name != null) gs.fill = resolveSpaceName(name, res, doc, ctx);
            break;
          }
          case 'sc': case 'scn': {
            const name = findLastName(ops);
            const comps = collectNums(ops);
            if (name != null && !comps.length) gs.fill = { model: 'Pattern', spots: [], comps: [] };
            else gs.fill = { ...gs.fill, comps };
            break;
          }
          case 'RG':
            ctx.colorModels.add('DeviceRGB');
            break;
          case 'K':
            ctx.colorModels.add('DeviceCMYK');
            break;
          case 'CS': case 'SC': case 'SCN': {
            // штриховые/объявленные пространства: использование модели фиксируем
            const name = findLastName(ops);
            if (name != null && (op === 'CS' || res.colorSpaces.has(name))) {
              describeColorSpace(res.colorSpaces.get(name) ?? name, doc, ctx);
            }
            break;
          }
          case 'gs': {
            const name = findLastName(ops);
            if (name != null) {
              const eg = res.extGState.get(name);
              if (eg) {
                for (const key of ['ca', 'CA']) {
                  const v = eg[key];
                  if (typeof v === 'number' && v < 1) ctx.hasTransparency = true;
                }
                if (eg['SMask'] != null && eg['SMask'] !== 'None') ctx.hasTransparency = true;
                const bm = eg['BM'];
                const modes = Array.isArray(bm) ? bm : [bm];
                for (const m of modes) if (typeof m === 'string' && m !== 'Normal') ctx.hasTransparency = true;
              }
            }
            break;
          }
          case 'Tf': {
            const n = collectNums(ops);
            if (n.length) gs.fontSize = n[n.length - 1];
            break;
          }
          case 'Tm': {
            const m = lastSix(ops);
            if (m) gs.tm = m;
            break;
          }
          case 'Td': case 'TD': {
            const t = lastTwo(ops);
            if (t) gs.tm = mul(gs.tm, [1, 0, 0, 1, t[0], t[1]]);
            break;
          }
          case 'BT':
            gs.tm = [...IDENTITY];
            break;
          case 'ET':
            break;
          case 'Tj': case 'TJ': case "'": case '"':
            paintText();
            break;
          case 'm': case 'l': {
            const t = lastTwo(ops);
            if (t) pathPts.push(t);
            break;
          }
          case 'c': case 'v': case 'y': {
            const n = collectNums(ops);
            if (n.length >= 2) pathPts.push([n[n.length - 2], n[n.length - 1]]);
            break;
          }
          case 're': {
            const n = collectNums(ops);
            if (n.length >= 4) {
              const [x, y, w, h] = [n[n.length - 4], n[n.length - 3], n[n.length - 2], n[n.length - 1]];
              pathPts.push([x, y], [x + w, y + h]);
            }
            break;
          }
          case 'h': case 'W': case 'W*':
            break;
          case 'n':
            pathPts = [];
            break;
          case 'S': case 's':
            paintStroke();
            break;
          case 'f': case 'F': case 'f*':
            paintFill();
            break;
          case 'B': case 'B*': case 'b': case 'b*':
            paintFill();
            paintStroke();
            break;
          case 'sh':
            ctx.hasGradients = true;
            break;
          case 'Do': {
            const name = findLastName(ops);
            if (name != null) {
              const ref = res.xobjects.get(name);
              if (ref !== undefined) {
                const stream = doc.streamOf(ref);
                if (stream?.dict['Subtype'] === 'Image') placeImage(name);
                else if (stream?.dict['Subtype'] === 'Form') await placeForm(ref);
              }
            }
            break;
          }
          case 'BI': {
            // inline-изображение: пропускаем до EI
            const ei = st.s.indexOf('EI', st.pos);
            st.pos = ei >= 0 ? ei + 2 : st.s.length;
            ctx.warnings.push('Inline-изображение пропущено (не поддерживается)');
            break;
          }
          default:
            break; // неизвестные операторы молча игнорируем
        }
      } catch { /* сбой оператора не должен ронять анализ страницы */ }
      continue;
    }
    st.pos++; // прочий символ пропускаем
  }
}

// ---- точка входа ----

export async function analyzePdf(bytes: Uint8Array, inflate: Inflate): Promise<LayoutFacts> {
  const facts = emptyFacts();
  const ctx: GlobalCtx = {
    fonts: new Map(),
    colorModels: new Set(),
    spotNames: new Set(),
    hasTransparency: false,
    hasGradients: false,
    minLineMm: null,
    minTextMm: null,
    minDensityPct: null,
    maxInkSumPct: null,
    minMarginMm: null,
    warnings: facts.warnings,
  };
  try {
    const doc = await parsePdf(bytes, inflate);
    facts.encrypted = doc.encrypted;
    facts.pageCount = doc.pages.length;
    facts.warnings.push(...doc.warnings);
    if (doc.encrypted) {
      facts.warnings.push('Файл зашифрован — содержимое не анализировалось');
      return facts;
    }

    // опциональные слои: невидимые и заблокированные запрещены
    const oc = doc.catalog ? asDict(doc.resolve(doc.catalog['OCProperties'])) : null;
    if (oc) {
      facts.hasOptionalContent = true;
      const d = asDict(doc.resolve(oc['D']));
      const off = d ? d['OFF'] : null;
      facts.hasHiddenLayers = Array.isArray(off) && off.length > 0;
    }

    const allImages: ImageFact[] = [];
    for (const page of doc.pages) {
      if (page.group && page.group['S'] === 'Transparency') ctx.hasTransparency = true;
      const res = buildRes(doc, page.resources, ctx);
      for (const fact of res.images.values()) allImages.push(fact);
      const bbox: PageBBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, hasContent: false };
      if (page.contents) {
        await runContent(page.contents, res, ctx, bbox, doc, inflate, [...IDENTITY], 0, new Set());
      }
      if (bbox.hasContent && page.mediaBox) {
        const [x0, y0, x1, y1] = page.mediaBox;
        const marginPt = Math.min(bbox.minX - x0, x1 - bbox.maxX, bbox.minY - y0, y1 - bbox.maxY);
        const marginMm = marginPt * PT_TO_MM;
        ctx.minMarginMm = ctx.minMarginMm == null ? marginMm : Math.min(ctx.minMarginMm, marginMm);
      }
    }

    facts.fonts = [...ctx.fonts.values()];
    facts.images = allImages;
    facts.colorSpaces = [...ctx.colorModels];
    facts.spotColorNames = [...ctx.spotNames];
    facts.hasTransparency = ctx.hasTransparency;
    facts.hasGradients = ctx.hasGradients;
    facts.minLineWidthMm = ctx.minLineMm;
    facts.minTextHeightMm = ctx.minTextMm;
    facts.minFillDensityPct = ctx.minDensityPct;
    facts.maxInkSumPct = ctx.maxInkSumPct;
    facts.minMarginMm = ctx.minMarginMm;
  } catch (e) {
    facts.ok = false;
    facts.parseError = (e as Error).message;
  }
  return facts;
}
