// Синтетические PDF для тестов: сборщик пишет минимально корректные файлы с классической
// xref-таблицей и FlateDecode-потоками. Фабрики делают макеты с заранее известными
// свойствами — «идеальный» (в кривых, Pantone, нормальные линии) и «плохой» (шрифты, RGB,
// низкий dpi, прозрачность, градиент, тонкие линии, мелкий текст).
// Только для Node (zlib) — в браузерный бандл не входит.

import { deflateSync } from 'node:zlib';

export class PdfBuilder {
  objects: Array<{ dict: string; stream: Buffer | null }> = [];

  // Номера выдаются последовательно с 1 — ссылки можно вписывать в словари заранее.
  add(dict: string, stream: Buffer | null = null): number {
    this.objects.push({ dict, stream });
    return this.objects.length;
  }

  // Контент-поток: содержимое сжимается deflate, как в настоящих PDF.
  addContent(content: string): number {
    const data = deflateSync(Buffer.from(content, 'latin1'));
    return this.add(`<< /Length ${data.length} /Filter /FlateDecode >>`, data);
  }

  ref(num: number): string {
    return `${num} 0 R`;
  }

  build(rootNum: number, trailerExtra = ''): Buffer {
    const chunks: Buffer[] = [];
    let pos = 0;
    const push = (s: string | Buffer): void => {
      const b = Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1');
      chunks.push(b);
      pos += b.length;
    };
    push('%PDF-1.4\n');
    const offsets: number[] = [];
    this.objects.forEach((obj, i) => {
      const num = i + 1;
      offsets[num] = pos;
      push(`${num} 0 obj\n${obj.dict}\n`);
      if (obj.stream) {
        push('stream\n');
        push(obj.stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    });
    const xrefPos = pos;
    const size = this.objects.length + 1;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let num = 1; num <= this.objects.length; num++) {
      xref += `${String(offsets[num]).padStart(10, '0')} 00000 n \n`;
    }
    push(xref);
    push(`trailer\n<< /Size ${size} /Root ${rootNum} 0 R${trailerExtra} >>\nstartxref\n${xrefPos}\n%%EOF\n`);
    return Buffer.concat(chunks);
  }
}

// Векторный макет «в кривых» под требования шелкографии: один плашечный цвет Pantone
// (заливка 100%), линия 1 pt (≈0,35 мм), контент в 50 pt от края страницы.
export function makeGoodPdf(): Buffer {
  const b = new PdfBuilder();
  b.add('<< /Type /Catalog /Pages 2 0 R >>');
  b.add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  b.add(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
      '/Resources << /ColorSpace << /CS0 [/Separation /Pantone#20285#20C /DeviceCMYK 4 0 R] >> >> ' +
      '/Contents 5 0 R >>',
  );
  b.add('<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 0 0 1] /N 1 >>');
  b.addContent(
    [
      'q',
      '1 w',
      '100 100 m 200 100 l 200 200 l 100 200 l h',
      '/CS0 cs 1 scn',
      'f',
      '50 50 m 150 50 l S',
      'Q',
    ].join('\n'),
  );
  return b.build(1);
}

// «Плохой» макет: шрифты не в кривых (Helvetica 8 pt), RGB-заливка, тонкая линия 0,2 pt,
// картинка 100×100 px на 100 pt (72 dpi), полупрозрачность (ca 0,5), градиент (sh).
export function makeBadPdf(): Buffer {
  const b = new PdfBuilder();
  b.add('<< /Type /Catalog /Pages 2 0 R >>');
  b.add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  b.add(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
      '/Resources << /Font << /F1 5 0 R >> /XObject << /Im0 6 0 R >> /ExtGState << /GS1 7 0 R >> /Shading << /SH0 8 0 R >> >> ' +
      '/Contents 4 0 R >>',
  );
  b.addContent(
    [
      'q',
      '0.2 w',
      '50 50 m 150 50 l S',
      '1 0 0 rg',
      '100 100 100 100 re f',
      'q 100 0 0 100 300 300 cm /Im0 Do Q',
      '/GS1 gs',
      '/SH0 sh',
      'BT /F1 8 Tf 72 720 Td (Logo) Tj ET',
      'Q',
    ].join('\n'),
  );
  b.add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const imgData = Buffer.from('\x89PNG-fake-pixels-for-parser', 'latin1');
  b.add(
    `<< /Type /XObject /Subtype /Image /Width 100 /Height 100 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${imgData.length} >>`,
    imgData,
  );
  b.add('<< /Type /ExtGState /ca 0.5 >>');
  b.add('<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 1 0] /Extend [true true] >>');
  return b.build(1);
}

// Макет со скрытым слоем (OCProperties → OFF): невидимые слои запрещены общими ТТ.
export function makeHiddenLayersPdf(): Buffer {
  const b = new PdfBuilder();
  b.add('<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R] /D << /OFF [5 0 R] >> >> >>');
  b.add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  b.add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>');
  b.addContent('1 0 0 1 100 100 cm\n0 0 50 50 re f');
  b.add('<< /Type /OCG /Name (Скрытый слой) >>');
  return b.build(1);
}

// Зашифрованный PDF: содержимое не анализируется, проверка падает на пункте «защита».
export function makeEncryptedPdf(): Buffer {
  const b = new PdfBuilder();
  b.add('<< /Type /Catalog /Pages 2 0 R >>');
  b.add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  b.add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>');
  b.add('<< /Filter /Standard /V 1 /R 2 >>');
  return b.build(1, ' /Encrypt 4 0 R');
}

// Многостраничный макет: факты агрегируются по всем страницам.
export function makeMultiPagePdf(count: number): Buffer {
  const b = new PdfBuilder();
  const pagesRef = 2;
  const kids: string[] = [];
  for (let i = 0; i < count; i++) {
    const pageNum = b.objects.length + 1;
    kids.push(`${pageNum} 0 R`);
    b.add(
      `<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 595 842] /Contents ${b.objects.length + 2} 0 R >>`,
    );
    b.addContent(`1 0 0 1 ${50 + i} 50 cm\n0 0 30 30 re f`);
  }
  b.objects.unshift(
    { dict: `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`, stream: null },
    { dict: `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${count} >>`, stream: null },
  );
  return b.build(1);
}

// Макет с картинкой заданного dpi: пиксели подобраны под размер размещения.
export function makeImageDpiPdf(dpi: number): Buffer {
  const px = 300;
  const pt = (px * 72) / dpi;
  const b = new PdfBuilder();
  b.add('<< /Type /Catalog /Pages 2 0 R >>');
  b.add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  b.add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>');
  b.addContent(`q ${pt} 0 0 ${pt} 100 100 cm /Im0 Do Q`);
  const imgData = Buffer.alloc(16);
  b.add(
    `<< /Type /XObject /Subtype /Image /Width ${px} /Height ${px} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${imgData.length} >>`,
    imgData,
  );
  return b.build(1);
}
