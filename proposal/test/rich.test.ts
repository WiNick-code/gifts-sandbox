// Ограниченный rich-text: HTML собирается только из известных узлов, текст экранируется,
// ссылки без понятной схемы не проходят; нормализация приводит любой JSON к схеме или отказывает.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RICH_MAX_CHARS, isRichDoc, normalizeRich, plainToRich, richToHtml, richToPlain, safeHref } from '../src/index.ts';

test('текст из карточки → документ; пустая строка — пустой абзац, а не отсутствие документа', () => {
  assert.deepEqual(plainToRich('Строка одна\n\n  Строка два  \n'), {
    type: 'doc',
    content: [
      { type: 'p', content: [{ type: 'text', text: 'Строка одна' }] },
      { type: 'p', content: [{ type: 'text', text: 'Строка два' }] },
    ],
  });
  assert.equal(plainToRich('').content.length, 1);
  assert.equal(richToPlain(plainToRich('a\nb')), 'a\nb');
  assert.equal(richToPlain(null), '');
});

test('HTML: экранирование, порядок выделений, списки, выравнивание, безопасные ссылки', () => {
  const doc = {
    type: 'doc' as const,
    content: [
      { type: 'p' as const, align: 'center' as const, content: [{ type: 'text' as const, text: 'a<b>&"\'', marks: ['b', 'i', 'u'] as Array<'b' | 'i' | 'u'>, href: 'https://example.invalid/?a=1&b=2' }] },
      { type: 'ul' as const, items: [[{ type: 'text' as const, text: 'раз' }], [{ type: 'text' as const, text: 'два' }]] },
      { type: 'ol' as const, items: [[{ type: 'text' as const, text: 'первый\nвторая строка' }]] },
      { type: 'h2' as const, content: [{ type: 'text' as const, text: 'Заголовок' }] },
      { type: 'p' as const, content: [{ type: 'text' as const, text: 'ссылка', href: 'javascript:alert(1)' }] },
    ],
  };
  assert.equal(
    richToHtml(doc),
    '<p class="kp-a-center"><a href="https://example.invalid/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"><strong><em><u>a&lt;b&gt;&amp;&quot;&#39;</u></em></strong></a></p>' +
      '<ul><li>раз</li><li>два</li></ul><ol><li>первый<br>вторая строка</li></ol><h2>Заголовок</h2><p>ссылка</p>',
  );
  assert.equal(safeHref('mailto:a@example.invalid'), 'mailto:a@example.invalid');
  assert.equal(safeHref('/relative/path'), undefined);
  assert.equal(safeHref('data:text/html,x'), undefined);
  assert.equal(safeHref(42), undefined);
});

test('нормализация: формы ProseMirror и редактора, неизвестные узлы, пустое и слишком длинное', () => {
  const pm = normalizeRich({ type: 'doc', content: [
    { type: 'paragraph', attrs: { textAlign: 'right' }, content: [
      { type: 'text', text: 'pm', marks: [{ type: 'bold' }, { type: 'italic' }, { type: 'strike' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'after' },
    ] },
    { type: 'bulletList', content: [] },
  ] });
  // marks в стиле ProseMirror — объекты; распознаются только плоские флаги и массив имён
  assert.deepEqual(pm, { type: 'doc', content: [{ type: 'p', align: 'right', content: [{ type: 'text', text: 'pm' }, { type: 'text', text: '\n' }, { type: 'text', text: 'after' }] }] });

  const flat = normalizeRich([{ type: 'p', content: [{ type: 'text', text: 'x', bold: true, underline: true }] }]);
  assert.deepEqual(flat?.content[0], { type: 'p', content: [{ type: 'text', text: 'x', marks: ['b', 'u'] }] });
  const names = normalizeRich([{ type: 'p', content: [{ type: 'text', text: 'x', marks: ['i', 'b', 'unknown'] }] }]);
  assert.deepEqual(names?.content[0], { type: 'p', content: [{ type: 'text', text: 'x', marks: ['b', 'i'] }] });

  assert.equal(normalizeRich({ type: 'doc', content: [{ type: 'image', src: 'x' }, { type: 'p', content: [] }] }), null);
  assert.equal(normalizeRich(''), null);
  assert.equal(normalizeRich(null), null);
  assert.deepEqual(normalizeRich('Просто строка'), { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Просто строка' }] }] }, 'строка — абзац');
  assert.equal(normalizeRich([{ type: 'p', content: 'Текст строкой' }]) !== null, true);
  assert.equal(normalizeRich([{ type: 'p', content: [{ type: 'text', text: 'x'.repeat(RICH_MAX_CHARS + 1) }] }]), null);
  assert.equal(isRichDoc({ type: 'doc', content: [] }), true);
  assert.equal(isRichDoc('doc'), false);
});
