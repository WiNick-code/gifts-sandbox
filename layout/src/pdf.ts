// Минимальный парсер PDF: достаёт страницы, ресурсы и декодированные контент-потоки —
// ровно то, что нужно анализу макета. Внешних зависимостей нет; распаковка FlateDecode
// инжектится (zlib в Node, DecompressionStream в браузере).
//
// Индекс объектов строится сканом заголовков «N G obj» по всему файлу с последующим
// разворачиванием объектных потоков (ObjStm, PDF 1.5+). Это проще полной обработки
// xref-таблиц и устойчивее к битым ссылкам; ложные срабатывания внутри потоков
// отсекаются проверкой синтаксиса при ленивом разборе. Трейлер ищем только ради
// /Root и /Encrypt.

import type { Inflate } from './types.ts';

// ---- значения PDF ----

export class PdfRef {
  num: number;
  gen: number;
  constructor(num: number, gen: number) {
    this.num = num;
    this.gen = gen;
  }
}

export interface PdfDict {
  [key: string]: PdfValue;
}

export type PdfValue = number | string | boolean | null | PdfRef | PdfValue[] | PdfDict;

export interface PdfStreamObject {
  dict: PdfDict;
  filters: string[]; // имена фильтров без слэша: ['FlateDecode', ...]
  raw: Uint8Array;
}

export interface IndirectObject {
  value: PdfValue | null;
  stream: PdfStreamObject | null;
}

export interface PdfPage {
  mediaBox: number[] | null; // [x0 y0 x1 y1] в пунктах
  resources: PdfDict | null;
  group: PdfDict | null; // /Group страницы (группа прозрачности)
  contents: string | null; // декодированный контент (latin1-строка)
}

export interface PdfDoc {
  encrypted: boolean;
  catalog: PdfDict | null;
  pages: PdfPage[];
  warnings: string[];
  // Разворачивает ссылку в значение (для словарей — сам словарь).
  resolve(v: PdfValue): PdfValue;
  // Поток по ссылке (потоки бывают только у косвенных объектов).
  streamOf(v: PdfValue): PdfStreamObject | null;
}

// ---- лексер (его же использует analyze.ts для операторов контента) ----

export const WS = ' \t\r\n\f\x00';
const NAME_STOP = WS + '()<>[]{}/%#';

// Побайтовая latin1-строка: charCodeAt(i) === байт i. TextDecoder('latin1') нельзя —
// в браузерах метка latin1 отображается на windows-1252 и ломает соответствие байтов.
export function toLatin1(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

export interface ParseState {
  s: string;
  pos: number;
}

export function skipWs(st: ParseState): void {
  while (st.pos < st.s.length && WS.includes(st.s[st.pos])) st.pos++;
}

export function isWordChar(c: string): boolean {
  return /[A-Za-z0-9]/.test(c);
}

function matchKeyword(st: ParseState, kw: string): boolean {
  if (!st.s.startsWith(kw, st.pos)) return false;
  const after = st.s[st.pos + kw.length];
  if (after && isWordChar(after)) return false; // «obj» внутри «objX»
  st.pos += kw.length;
  return true;
}

export function parseName(st: ParseState): string {
  st.pos++; // '/'
  let out = '';
  while (st.pos < st.s.length) {
    const c = st.s[st.pos];
    if (c === '#' && /^[0-9A-Fa-f]{2}$/.test(st.s.slice(st.pos + 1, st.pos + 3))) {
      out += String.fromCharCode(parseInt(st.s.slice(st.pos + 1, st.pos + 3), 16));
      st.pos += 3;
    } else if (NAME_STOP.includes(c)) {
      break;
    } else {
      out += c;
      st.pos++;
    }
  }
  return out;
}

export function parseNumber(st: ParseState): number {
  const start = st.pos;
  if ('+-'.includes(st.s[st.pos])) st.pos++;
  let hasDigit = false;
  while (st.pos < st.s.length && /[0-9.]/.test(st.s[st.pos])) {
    if (/[0-9]/.test(st.s[st.pos])) hasDigit = true;
    st.pos++;
  }
  const str = st.s.slice(start, st.pos);
  if (!hasDigit || str === '.') throw new Error(`Некорректное число «${str}» на позиции ${start}`);
  const n = Number(str);
  if (!Number.isFinite(n)) throw new Error(`Некорректное число «${str}» на позиции ${start}`);
  return n;
}

export function parseLiteralString(st: ParseState): string {
  st.pos++; // '('
  let depth = 1;
  let out = '';
  while (st.pos < st.s.length) {
    const c = st.s[st.pos];
    if (c === '\\') {
      const n = st.s[st.pos + 1];
      if (n === 'n') { out += '\n'; st.pos += 2; }
      else if (n === 'r') { out += '\r'; st.pos += 2; }
      else if (n === 't') { out += '\t'; st.pos += 2; }
      else if (n === 'b') { out += '\b'; st.pos += 2; }
      else if (n === 'f') { out += '\f'; st.pos += 2; }
      else if (n === '(' || n === ')' || n === '\\') { out += n; st.pos += 2; }
      else if (n === '\r') {
        st.pos += 2;
        if (st.s[st.pos] === '\n') st.pos++; // перенос строки внутри строки
      } else if (n === '\n') { st.pos += 2; }
      else if (/[0-7]/.test(n)) {
        let oct = '';
        let p = st.pos + 1;
        while (p < st.s.length && oct.length < 3 && /[0-7]/.test(st.s[p])) { oct += st.s[p]; p++; }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        st.pos = p;
      } else { out += n ?? ''; st.pos += 2; }
    } else if (c === '(') { depth++; out += c; st.pos++; }
    else if (c === ')') {
      depth--;
      st.pos++;
      if (depth === 0) return out;
      out += c;
    } else { out += c; st.pos++; }
  }
  throw new Error('Строка без закрывающей скобки');
}

export function parseHexString(st: ParseState): string {
  st.pos++; // '<'
  let hex = '';
  while (st.pos < st.s.length && st.s[st.pos] !== '>') {
    if (/[0-9A-Fa-f]/.test(st.s[st.pos])) hex += st.s[st.pos];
    st.pos++;
  }
  if (hex.length % 2) hex += '0';
  st.pos++; // '>'
  let out = '';
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

export function parseDict(st: ParseState): PdfDict {
  st.pos += 2; // '<<'
  const dict: PdfDict = {};
  for (;;) {
    skipWs(st);
    if (st.s.startsWith('>>', st.pos)) { st.pos += 2; return dict; }
    if (st.s[st.pos] !== '/') throw new Error(`Ожидалось имя ключа словаря, позиция ${st.pos}`);
    const key = parseName(st);
    skipWs(st);
    dict[key] = parseValue(st);
  }
}

function parseArray(st: ParseState): PdfValue[] {
  st.pos++; // '['
  const out: PdfValue[] = [];
  for (;;) {
    skipWs(st);
    if (st.s[st.pos] === ']') { st.pos++; return out; }
    out.push(parseValue(st));
  }
}

export function parseValue(st: ParseState): PdfValue {
  skipWs(st);
  const c = st.s[st.pos];
  if (st.s.startsWith('<<', st.pos)) return parseDict(st);
  if (c === '[') return parseArray(st);
  if (c === '(') return parseLiteralString(st);
  if (c === '<') return parseHexString(st);
  if (c === '/') return parseName(st);
  if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) {
    const first = parseNumber(st);
    // Может оказаться ссылкой «num gen R»
    const save = st.pos;
    skipWs(st);
    if (st.s[st.pos] >= '0' && st.s[st.pos] <= '9') {
      const gen = parseNumber(st);
      skipWs(st);
      if (st.s[st.pos] === 'R' && !isWordChar(st.s[st.pos + 1] ?? '')) {
        st.pos++;
        return new PdfRef(first, gen);
      }
    }
    st.pos = save;
    return first;
  }
  if (st.s.startsWith('true', st.pos) && !isWordChar(st.s[st.pos + 4] ?? '')) { st.pos += 4; return true; }
  if (st.s.startsWith('false', st.pos) && !isWordChar(st.s[st.pos + 5] ?? '')) { st.pos += 5; return false; }
  if (st.s.startsWith('null', st.pos) && !isWordChar(st.s[st.pos + 4] ?? '')) { st.pos += 4; return null; }
  throw new Error(`Неизвестный токен «${c}» на позиции ${st.pos}`);
}

function isDict(v: PdfValue | null | undefined): v is PdfDict {
  return v != null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof PdfRef);
}

// ---- разбор косвенных объектов и потоков ----

function parseIndirectAt(st: ParseState, resolveLength: (v: PdfValue) => PdfValue, bytes: Uint8Array): IndirectObject {
  parseNumber(st); // номер
  skipWs(st);
  parseNumber(st); // поколение
  skipWs(st);
  if (!matchKeyword(st, 'obj')) throw new Error(`Не «obj» после номера объекта (позиция ${st.pos})`);
  skipWs(st);
  const value = parseValue(st);
  if (!isDict(value)) return { value, stream: null };
  // словарь может оказаться потоковым объектом
  skipWs(st);
  if (!st.s.startsWith('stream', st.pos) || isWordChar(st.s[st.pos + 6] ?? '')) {
    return { value, stream: null };
  }
  st.pos += 6;
  if (st.s[st.pos] === '\r') st.pos++;
  if (st.s[st.pos] === '\n') st.pos++;
  const dataStart = st.pos;

  let length: number | null = null;
  const lenVal = value['Length'];
  if (typeof lenVal === 'number') length = lenVal;
  else if (lenVal instanceof PdfRef) {
    const resolved = resolveLength(lenVal);
    if (typeof resolved === 'number') length = resolved;
  }

  let dataEnd = -1;
  if (length != null && length >= 0 && dataStart + length <= st.s.length) {
    // после данных (возможно, с переводом строки) должен идти endstream
    if (/^\s*endstream/.test(st.s.slice(dataStart + length, dataStart + length + 32))) {
      dataEnd = dataStart + length;
    }
  }
  if (dataEnd < 0) {
    const end = st.s.indexOf('endstream', dataStart);
    if (end < 0) throw new Error('Поток без endstream');
    dataEnd = end;
  }

  const filters: string[] = [];
  const filter = value['Filter'];
  if (typeof filter === 'string') filters.push(filter);
  else if (Array.isArray(filter)) {
    for (const f of filter) if (typeof f === 'string') filters.push(f);
  }

  return { value, stream: { dict: value, filters, raw: bytes.subarray(dataStart, dataEnd) } };
}

// Распаковка потока: без фильтров — как есть; FlateDecode — inflate; прочие (DCT и т.п.)
// не поддерживаем — контент с ними помечаем предупреждением.
export async function decodeStream(
  stream: PdfStreamObject,
  inflate: Inflate,
  warnings: string[],
): Promise<Uint8Array | null> {
  const foreign = stream.filters.filter((f) => f !== 'FlateDecode');
  if (foreign.length) {
    warnings.push(`Фильтр ${foreign.join(', ')} не поддерживается — поток пропущен`);
    return null;
  }
  if (!stream.filters.length) return stream.raw;
  try {
    return new Uint8Array(await inflate(stream.raw));
  } catch { /* пробуем без хвостовых пробелов — длина потока иногда врёт */ }
  let end = stream.raw.length;
  while (end > 0 && (stream.raw[end - 1] === 0x0a || stream.raw[end - 1] === 0x0d || stream.raw[end - 1] === 0x20)) end--;
  try {
    return new Uint8Array(await inflate(stream.raw.subarray(0, end)));
  } catch {
    warnings.push('Не удалось распаковать поток FlateDecode');
    return null;
  }
}

// ---- разбор файла ----

interface ObjectMap {
  s: string;
  bytes: Uint8Array;
  offsets: Map<number, number[]>; // num → позиции заголовков (последняя — самая свежая)
  objects: Map<number, IndirectObject | null>;
  warnings: string[];
}

// Скан заголовков «N G obj». Позиции храним списком: инкрементальные обновления
// дописывают новые версии объектов в конец, а ложные срабатывания внутри потоков
// отсекаются при разборе (пробуем позиции с последней).
const OBJ_HEADER_RE = /(?:^|[^0-9])([0-9]+)[\x09\x0a\x0c\x0d\x20]+([0-9]+)[\x09\x0a\x0c\x0d\x20]+obj(?![A-Za-z0-9])/g;

function getObject(map: ObjectMap, num: number): IndirectObject | null {
  if (map.objects.has(num)) return map.objects.get(num) ?? null;
  const list = map.offsets.get(num);
  if (!list?.length) {
    map.objects.set(num, null);
    return null;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    try {
      const obj = parseIndirectAt(
        { s: map.s, pos: list[i] },
        (v) => resolveValue(map, v),
        map.bytes,
      );
      map.objects.set(num, obj);
      return obj;
    } catch { /* версия битая — пробуем предыдущую */ }
  }
  map.objects.set(num, null);
  return null;
}

function resolveValue(map: ObjectMap, v: PdfValue): PdfValue {
  return v instanceof PdfRef ? (getObject(map, v.num)?.value ?? null) : v;
}

// Объектные потоки (PDF 1.5+): объекты без собственных заголовков — разворачиваем в карту.
async function expandObjectStreams(map: ObjectMap, inflate: Inflate): Promise<void> {
  for (const [, positions] of map.offsets) {
    for (const pos of positions) {
      if (!map.s.slice(pos, pos + 256).includes('/ObjStm')) continue;
      let obj: IndirectObject | null;
      try {
        obj = parseIndirectAt({ s: map.s, pos }, (v) => resolveValue(map, v), map.bytes);
      } catch { continue; }
      const dict = isDict(obj?.value) ? obj.value : null;
      if (!obj?.stream || !dict || dict['Type'] !== 'ObjStm') continue;
      const decoded = await decodeStream(obj.stream, inflate, map.warnings);
      if (!decoded) {
        map.warnings.push('Объектный поток не распакован — часть объектов недоступна');
        continue;
      }
      const ds = toLatin1(decoded);
      const n = dict['N'];
      const first = dict['First'];
      if (typeof n !== 'number' || typeof first !== 'number') continue;
      const st: ParseState = { s: ds, pos: 0 };
      const pairs: Array<[number, number]> = [];
      for (let i = 0; i < n; i++) {
        try {
          const onum = parseNumber(st);
          skipWs(st);
          const rel = parseNumber(st);
          skipWs(st);
          pairs.push([onum, rel]);
        } catch { break; }
      }
      for (const [onum, rel] of pairs) {
        try {
          const ost: ParseState = { s: ds, pos: first + rel };
          map.objects.set(onum, { value: parseValue(ost), stream: null });
        } catch {
          map.objects.set(onum, null);
        }
      }
    }
  }
}

function findTrailer(map: ObjectMap): PdfDict | null {
  const sx = map.s.lastIndexOf('startxref');
  if (sx >= 0) {
    const st: ParseState = { s: map.s, pos: sx + 'startxref'.length };
    try {
      skipWs(st);
      const off = parseNumber(st);
      if (off >= 0 && off < map.s.length) {
        const at: ParseState = { s: map.s, pos: off };
        skipWs(at);
        if (map.s.startsWith('xref', at.pos)) {
          const tPos = map.s.indexOf('trailer', off);
          if (tPos >= 0) {
            const tst: ParseState = { s: map.s, pos: tPos + 7 };
            skipWs(tst);
            return parseDict(tst);
          }
        } else {
          // xref-поток: словарь объекта и есть трейлер
          const o = parseIndirectAt(at, (v) => resolveValue(map, v), map.bytes);
          if (isDict(o.value)) return o.value;
        }
      }
    } catch { /* переходим к фолбэку */ }
  }
  const tPos = map.s.lastIndexOf('trailer');
  if (tPos >= 0) {
    try {
      const tst: ParseState = { s: map.s, pos: tPos + 7 };
      skipWs(tst);
      return parseDict(tst);
    } catch { /* нет трейлера — каталог ищем сканом */ }
  }
  return null;
}

function findCatalog(map: ObjectMap): PdfDict | null {
  const m = /\/Type\s*\/Catalog\b/.exec(map.s);
  if (!m) return null;
  let last: number | null = null;
  for (const h of map.s.slice(0, m.index).matchAll(OBJ_HEADER_RE)) {
    last = (h.index ?? 0) + (h.index === 0 ? 0 : 1);
  }
  if (last == null) return null;
  try {
    const o = parseIndirectAt({ s: map.s, pos: last }, (v) => resolveValue(map, v), map.bytes);
    return isDict(o.value) ? o.value : null;
  } catch {
    return null;
  }
}

function toMediaBox(v: PdfValue): number[] | null {
  if (!Array.isArray(v) || v.length < 4) return null;
  const nums = v.slice(0, 4);
  if (nums.every((n) => typeof n === 'number')) return nums as number[];
  return null;
}

interface PageAcc {
  dict: PdfDict;
  mediaBox: number[] | null;
  resources: PdfDict | null;
  group: PdfDict | null;
}

export async function parsePdf(bytes: Uint8Array, inflate: Inflate): Promise<PdfDoc> {
  const s = toLatin1(bytes);
  if (s.slice(0, 1024).indexOf('%PDF-') < 0) {
    throw new Error('Файл не похож на PDF: нет заголовка %PDF');
  }
  const map: ObjectMap = { s, bytes, offsets: new Map(), objects: new Map(), warnings: [] };
  for (const m of s.matchAll(OBJ_HEADER_RE)) {
    const num = Number(m[1]);
    const start = (m.index ?? 0) + (m.index === 0 ? 0 : 1); // пропустить захваченный нецифровой символ
    const list = map.offsets.get(num) ?? [];
    list.push(start);
    map.offsets.set(num, list);
  }
  await expandObjectStreams(map, inflate);

  const trailer = findTrailer(map);
  const encrypted = trailer != null && trailer['Encrypt'] != null;

  let catalog: PdfDict | null = null;
  const root = trailer?.['Root'];
  if (root != null) {
    const resolved = resolveValue(map, root);
    if (isDict(resolved)) catalog = resolved;
  }
  if (!catalog) catalog = findCatalog(map);
  if (!catalog) throw new Error('Не найден каталог документа (Root)');

  // Обход дерева страниц с наследованием MediaBox и Resources
  const acc: PageAcc[] = [];
  const collect = (node: PdfValue, inherited: { mediaBox: number[] | null; resources: PdfValue | null }): void => {
    const dict = resolveValue(map, node);
    if (!isDict(dict)) return;
    if (dict['Kids'] != null) {
      const mediaBox = toMediaBox(dict['MediaBox']) ?? inherited.mediaBox;
      const resources = dict['Resources'] ?? inherited.resources;
      const kids = dict['Kids'];
      if (Array.isArray(kids)) for (const kid of kids) collect(kid, { mediaBox, resources });
      return;
    }
    const resolvedRes = resolveValue(map, dict['Resources'] ?? inherited.resources);
    const group = resolveValue(map, dict['Group']);
    acc.push({
      dict,
      mediaBox: toMediaBox(dict['MediaBox']) ?? inherited.mediaBox,
      resources: isDict(resolvedRes) ? resolvedRes : null,
      group: isDict(group) ? group : null,
    });
  };
  collect(catalog['Pages'], { mediaBox: null, resources: null });

  const pages: PdfPage[] = [];
  for (let i = 0; i < acc.length; i++) {
    const pd = acc[i];
    let contents: string | null = null;
    const parts: string[] = [];
    const decodeOne = async (v: PdfValue): Promise<void> => {
      if (!(v instanceof PdfRef)) return;
      const obj = getObject(map, v.num);
      if (!obj?.stream) return;
      const data = await decodeStream(obj.stream, inflate, map.warnings);
      if (data) parts.push(toLatin1(data));
    };
    try {
      const contVal = pd.dict['Contents'];
      if (contVal instanceof PdfRef) await decodeOne(contVal);
      else if (Array.isArray(contVal)) for (const item of contVal) await decodeOne(item);
      if (parts.length) contents = parts.join('\n');
      else if (contVal != null) map.warnings.push(`Контент страницы ${i + 1} не декодирован`);
    } catch {
      map.warnings.push(`Контент страницы ${i + 1} не декодирован`);
    }
    pages.push({ mediaBox: pd.mediaBox, resources: pd.resources, group: pd.group, contents });
  }

  return {
    encrypted,
    catalog,
    pages,
    warnings: map.warnings,
    resolve: (v: PdfValue): PdfValue => resolveValue(map, v),
    streamOf: (v: PdfValue): PdfStreamObject | null => {
      if (!(v instanceof PdfRef)) return null;
      return getObject(map, v.num)?.stream ?? null;
    },
  };
}
