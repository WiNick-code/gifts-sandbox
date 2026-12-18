// Картинки без внешних библиотек: формат по байтам (не по расширению), размеры PNG/JPEG/SVG,
// data:-URI для SVG и запасная картинка, чтобы документ никогда не остался без изображения.

import type { ImageKind, SnapshotImage } from './types.ts';

export const MIME_OF: Record<ImageKind, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
};

const bytesOf = (data: string): Uint8Array => {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

const base64Of = (bytes: Uint8Array): string => {
  let bin = '';
  const CHUNK = 0x8000; // String.fromCharCode с сотнями тысяч аргументов переполняет стек
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${base64Of(new TextEncoder().encode(svg))}`;
}

export function bytesToDataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${base64Of(bytes)}`;
}

export function dataUrlToBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
  const m = dataUrl.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i);
  if (!m) return null;
  try {
    return { mime: m[1].toLowerCase(), bytes: bytesOf(m[2].replace(/\s+/g, '')) };
  } catch {
    return null;
  }
}

export function imageKind(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('<') && /<svg[\s>]/i.test(head)) return 'svg';
  return null;
}

export function imageSize(bytes: Uint8Array, kind: ImageKind): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (kind === 'png') {
    if (bytes.length < 24) return null;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (kind === 'jpeg') {
    // Идём по сегментам до SOF: там высота и ширина кадра.
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xff) {
        i += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (i + 4 > bytes.length) return null;
      const len = view.getUint16(i + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
      i += 2 + len;
    }
    return null;
  }
  const tag = new TextDecoder().decode(bytes.subarray(0, 4096)).match(/<svg[^>]*>/i);
  if (!tag) return null;
  const w = tag[0].match(/\swidth="?(\d+(?:\.\d+)?)/i);
  const h = tag[0].match(/\sheight="?(\d+(?:\.\d+)?)/i);
  if (w && h) return { width: Math.round(Number(w[1])), height: Math.round(Number(h[1])) };
  const vb = tag[0].match(/viewBox="[\d.\s-]+?\s(\d+(?:\.\d+)?)\s(\d+(?:\.\d+)?)"/i);
  if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
  return null;
}

// Запасная картинка: нейтральная подложка с контуром коробки. Нужна только там, где у товара
// нет иллюстрации (тест проверяет, что в прототипе таких нет).
const PLACEHOLDER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#f1f3f6"/>' +
  '<g fill="none" stroke="#8a93a3" stroke-width="14" stroke-linejoin="round"><path d="M250 330h300v300H250z"/>' +
  '<path d="M230 270h340v60H230z"/><path d="M400 270v360"/><path d="M400 270c-60-110-170-70-120 0M400 270c60-110 170-70 120 0"/></g></svg>';

export function placeholderImage(alt: string): SnapshotImage {
  return { ref: 'placeholder', source: 'catalog', mime: 'image/svg+xml', dataUrl: svgDataUri(PLACEHOLDER_SVG), alt };
}
