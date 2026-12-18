// Мини-редактор ограниченного rich-text (contenteditable) ↔ JSON документа ядра КП
// (proposal/src/rich.ts): абзацы, заголовки, списки, жирный / курсив / подчёркивание,
// выравнивание, ссылка. Один и тот же модуль работает в Next-прототипе (импорт) и в
// статической странице (встраивается при сборке). Импортов нет — только браузерные API.
//
// Редактор не доверяет ни буферу обмена, ни браузерной правке DOM: вставка — только plain text,
// после каждого изменения из DOM убирается всё вне схемы. Окончательная граница доверия — ядро
// (normalizeRich внутри applyOverrides): на сервере то же самое проверяется ещё раз.

// ---- JSON → HTML редактора (та же схема, что richToHtml ядра, без классов документа) ----
export function richEditorHtml(doc) {
  const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ENT[c]);
  const inline = (nodes) =>
    (nodes ?? [])
      .map((n) => {
        let h = esc(n.text).replace(/\n/g, '<br>');
        if (n.marks?.includes('u')) h = `<u>${h}</u>`;
        if (n.marks?.includes('i')) h = `<em>${h}</em>`;
        if (n.marks?.includes('b')) h = `<strong>${h}</strong>`;
        return n.href ? `<a href="${esc(n.href)}">${h}</a>` : h;
      })
      .join('');
  const blocks = (doc?.content ?? []).map((b) => {
    if (Array.isArray(b.items)) return `<${b.type}>${b.items.map((it) => `<li>${inline(it)}</li>`).join('')}</${b.type}>`;
    const style = b.align && b.align !== 'left' ? ` style="text-align:${b.align}"` : '';
    if (b.type === 'p') return `<p${style}>${inline(b.content) || '<br>'}</p>`;
    return `<${b.type}${style}>${inline(b.content)}</${b.type}>`;
  });
  return blocks.join('') || '<p><br></p>';
}

const BLOCK_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'BLOCKQUOTE', 'PRE', 'TABLE', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'DL', 'DT', 'DD', 'FORM', 'FIELDSET', 'CENTER']);
const INLINE_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'A', 'BR']);
const KEEP_TAGS = new Set(['P', 'H2', 'H3', 'UL', 'OL', 'LI']);
const MARK_OF = { STRONG: 'b', B: 'b', EM: 'i', I: 'i', U: 'u' };

const isHref = (s) => /^https?:\/\//i.test(s) || /^mailto:/i.test(s);

// Из атрибутов остаются только безопасный href у ссылки и выравнивание.
function cleanAttrs(el) {
  const keep = [];
  for (const a of el.attributes) {
    if (el.nodeName === 'A' && a.name === 'href' && isHref(a.value)) keep.push(['href', a.value]);
    if (a.name === 'style' && /^text-align:\s*(left|center|right)\s*;?$/.test(a.value.trim())) keep.push(['style', a.value.trim()]);
  }
  [...el.attributes].forEach((a) => el.removeAttribute(a.name));
  keep.forEach(([name, value]) => el.setAttribute(name, value));
}

// DOM → схема: чужие инлайн-теги раскрываются, чужие блоки становятся абзацами, атрибуты убираются.
function sanitize(root) {
  const fix = (el) => {
    [...el.childNodes].forEach((node) => {
      if (node.nodeType === 3) return;
      if (node.nodeType !== 1) {
        node.remove();
        return;
      }
      fix(node);
      const tag = node.nodeName;
      if (INLINE_TAGS.has(tag)) {
        if (tag === 'A' && !isHref(node.getAttribute('href') ?? '')) node.replaceWith(...node.childNodes);
        else cleanAttrs(node);
        return;
      }
      if (KEEP_TAGS.has(tag)) {
        cleanAttrs(node);
        return;
      }
      const heading = tag.match(/^H([1-6])$/);
      if (heading || BLOCK_TAGS.has(tag)) {
        const repl = document.createElement(heading ? (Number(heading[1]) <= 2 ? 'h2' : 'h3') : 'p');
        repl.append(...node.childNodes);
        node.replaceWith(repl);
        return;
      }
      node.replaceWith(...node.childNodes);
    });
  };
  fix(root);
  // текст и инлайн-узлы напрямую в корне оборачиваются в абзац
  const stray = [...root.childNodes].filter((n) => (n.nodeType === 3 ? n.nodeValue.trim() : !KEEP_TAGS.has(n.nodeName)));
  if (stray.length) {
    const p = document.createElement('p');
    stray.forEach((n) => p.appendChild(n));
    root.appendChild(p);
  }
  if (!root.children.length) root.innerHTML = '<p><br></p>';
}

const alignOf = (el) => {
  const m = (el.getAttribute('style') ?? '').match(/text-align:\s*(left|center|right)/) ?? [];
  if (m[1]) return m[1];
  const cls = [...(el.classList ?? [])].find((c) => c.startsWith('kp-a-'));
  return cls ? cls.slice(5) : null;
};

function inlineOf(node, marks, href, out) {
  if (node.nodeType === 3) {
    const text = node.nodeValue.replace(/\u00a0/g, ' ');
    if (!text) return;
    const prev = out[out.length - 1];
    const sameStyle = prev && !prev.href && !href && (prev.marks ?? []).length === marks.length && marks.every((m, i) => prev.marks[i] === m);
    // соседние куски одного стиля склеиваются — иначе после каждой правки текст дробится на беги
    if (sameStyle) prev.text += text;
    else out.push({ type: 'text', text, ...(marks.length ? { marks: [...marks] } : {}), ...(href ? { href } : {}) });
    return;
  }
  if (node.nodeType !== 1) return;
  const tag = node.nodeName;
  if (tag === 'BR') {
    const prev = out[out.length - 1];
    if (prev && !prev.href) prev.text += '\n';
    else out.push({ type: 'text', text: '\n' });
    return;
  }
  const mark = MARK_OF[tag];
  const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
  const own = tag === 'A' ? node.getAttribute('href') ?? '' : '';
  const nextHref = tag === 'A' && isHref(own) ? own : href;
  node.childNodes.forEach((c) => inlineOf(c, nextMarks, nextHref, out));
}

// DOM → JSON документа: только абзацы, заголовки и списки с разрешёнными выделениями.
function readBlocks(root) {
  const blocks = [];
  const para = (type, el, content) => {
    if (!content.some((n) => n.text.trim())) return;
    const align = alignOf(el);
    blocks.push({ type, ...(align && align !== 'left' ? { align } : {}), content });
  };
  const list = (el) => {
    const type = el.nodeName.toLowerCase();
    const items = [];
    // вложенные списки раскрываются в продолжение внешнего
    const collect = (ul) => {
      [...ul.children].forEach((li) => {
        if (li.nodeName !== 'LI') return;
        const content = [];
        li.childNodes.forEach((n) => {
          if (n.nodeType === 1 && (n.nodeName === 'UL' || n.nodeName === 'OL')) return;
          inlineOf(n, [], null, content);
        });
        if (content.some((n) => n.text.trim())) items.push(content);
        [...li.children].filter((c) => c.nodeName === 'UL' || c.nodeName === 'OL').forEach(collect);
      });
    };
    collect(el);
    if (items.length) blocks.push({ type, items });
  };
  const walk = (el) => {
    [...el.children].forEach((child) => {
      const tag = child.nodeName;
      if (tag === 'UL' || tag === 'OL') return list(child);
      if (tag === 'LI') return; // пункт вне списка не читается
      if ([...child.children].some((c) => !INLINE_TAGS.has(c.nodeName) && c.nodeName !== 'LI')) return walk(child);
      const content = [];
      child.childNodes.forEach((n) => inlineOf(n, [], null, content));
      const heading = tag.match(/^H([1-6])$/);
      para(heading ? (Number(heading[1]) <= 2 ? 'h2' : 'h3') : 'p', child, content);
    });
  };
  walk(root);
  return blocks;
}

const ALIGN_ICON = {
  left: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3h12M2 6.5h8M2 10h12M2 13.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  center: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3h12M4 6.5h8M2 10h12M4 13.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  right: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3h12M6 6.5h8M2 10h12M6 13.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
const BUTTONS = [
  ['bold', 'Жирный', '<b>B</b>'],
  ['italic', 'Курсив', '<i>I</i>'],
  ['underline', 'Подчёркивание', '<u>U</u>'],
  ['formatBlock', 'Абзац', 'Абзац', '<p>'],
  ['formatBlock', 'Заголовок', 'Заголовок', '<h2>'],
  ['formatBlock', 'Подзаголовок', 'Подзаголовок', '<h3>'],
  ['insertUnorderedList', 'Маркированный список', '• Список'],
  ['insertOrderedList', 'Нумерованный список', '1. Список'],
  ['justifyLeft', 'По левому краю', ALIGN_ICON.left],
  ['justifyCenter', 'По центру', ALIGN_ICON.center],
  ['justifyRight', 'По правому краю', ALIGN_ICON.right],
];
const TOGGLE_COMMANDS = new Set(['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList']);

// ---- редактор: панель инструментов + поле ввода ----
// options: { doc, onChange(doc | null), placeholder }
export function createRichEditor(container, options = {}) {
  const toolbar = document.createElement('div');
  toolbar.className = 're-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Форматирование');
  toolbar.innerHTML =
    BUTTONS.map(([cmd, title, label, value]) => `<button type="button" class="re-btn" data-cmd="${cmd}"${value ? ` data-value="${value}"` : ''} title="${title}" aria-label="${title}">${label}</button>`).join('') +
    `<button type="button" class="re-btn" data-cmd="link" title="Ссылка" aria-label="Ссылка">&lt;a&gt;</button>`;
  const linkRow = document.createElement('form');
  linkRow.className = 're-link';
  linkRow.hidden = true;
  linkRow.innerHTML =
    '<input type="url" name="href" placeholder="https://example.ru" aria-label="Адрес ссылки" autocomplete="off">' +
    '<button type="submit" class="re-btn re-ok">Добавить</button><button type="button" class="re-btn" data-cmd="unlink">Убрать ссылку</button>';
  const field = document.createElement('div');
  field.className = 're-field';
  field.setAttribute('contenteditable', 'true');
  field.setAttribute('role', 'textbox');
  field.setAttribute('aria-multiline', 'true');
  field.setAttribute('spellcheck', 'true');
  field.setAttribute('aria-label', options.label ?? 'Текст');
  field.dataset.placeholder = options.placeholder ?? '';
  const hint = document.createElement('p');
  hint.className = 're-hint';
  hint.textContent = 'Таблиц, цветов и шрифтов нет — web, PDF и Word показывают текст одинаково. Вставка из буфера — только текст.';
  container.append(toolbar, linkRow, field, hint);
  container.classList.add('re');

  let timer = null;
  let pending = false; // правка набрана, но ещё не ушла (задержка ниже)
  const emit = () => {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending = false;
      options.onChange?.(get());
    }, 250);
  };
  const refresh = () => {
    toolbar.querySelectorAll('[data-cmd]').forEach((b) => b.classList.toggle('on', TOGGLE_COMMANDS.has(b.dataset.cmd) && document.queryCommandState(b.dataset.cmd)));
  };
  const after = () => {
    sanitize(field);
    emit();
    refresh();
  };
  const run = (cmd, value) => {
    field.focus();
    document.execCommand('styleWithCSS', false, false);
    document.execCommand(cmd, false, value ?? null);
    after();
  };
  // Вставка — только текст: браузер сам превращает переносы строк в абзацы.
  field.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text) run('insertText', text);
  });
  field.addEventListener('input', after);
  field.addEventListener('dragover', (e) => e.preventDefault());
  field.addEventListener('drop', (e) => e.preventDefault());
  // клик по кнопке панели не снимает выделение в тексте
  toolbar.addEventListener('mousedown', (e) => e.preventDefault());
  toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (!b) return;
    if (b.dataset.cmd === 'link') {
      linkRow.hidden = !linkRow.hidden;
      if (!linkRow.hidden) linkRow.querySelector('input').focus();
      return;
    }
    run(b.dataset.cmd, b.dataset.value);
  });
  linkRow.addEventListener('mousedown', (e) => e.preventDefault());
  linkRow.querySelector('[data-cmd="unlink"]').addEventListener('click', () => {
    run('unlink');
    linkRow.hidden = true;
  });
  linkRow.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = linkRow.querySelector('input');
    const href = input.value.trim();
    if (!isHref(href)) {
      input.setCustomValidity('Только http(s):// или mailto:');
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) document.execCommand('insertText', false, href);
    run('createLink', href);
    linkRow.hidden = true;
    input.value = '';
  });
  const onSelection = () => {
    if (container.contains(document.getSelection()?.anchorNode)) refresh();
  };
  document.addEventListener('selectionchange', onSelection);

  function get() {
    const content = readBlocks(field);
    return content.length ? { type: 'doc', content } : null;
  }
  function set(doc) {
    // новое содержимое извне (сброс к источнику): набранное до этого больше не ждёт отправки
    clearTimeout(timer);
    pending = false;
    field.innerHTML = richEditorHtml(doc);
    refresh();
  }
  function focus() {
    field.focus();
    const r = document.createRange();
    r.selectNodeContents(field);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }
  function destroy() {
    // Непосланная правка уходит до уничтожения: шторку могли закрыть сразу после ввода
    clearTimeout(timer);
    if (pending) {
      pending = false;
      options.onChange?.(get());
    }
    document.removeEventListener('selectionchange', onSelection);
    container.classList.remove('re');
    container.innerHTML = '';
  }
  set(options.doc ?? null);
  return { get, set, focus, destroy, field };
}

// ---- картинка из файла: PNG/JPEG, не больше лимита; большое уменьшается на canvas ----
// Сервер принимает те же форматы и тот же лимит (MAX_IMAGE_BYTES), но проверяет байты сам.
export async function readImageFile(file, limits = {}) {
  const maxSide = limits.maxSide ?? 1600;
  const maxBytes = limits.maxBytes ?? 1024 * 1024;
  const isPng = file?.type === 'image/png';
  const isJpeg = file?.type === 'image/jpeg';
  if (!isPng && !isJpeg) throw new Error('Подходят только PNG и JPEG');
  if (file.size > 15 * 1024 * 1024) throw new Error('Файл больше 15 МБ — возьмите вариант поменьше');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Файл не читается как картинка'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const limit = Math.ceil((maxBytes / 3) * 4) + 40;
    // PNG хранит прозрачность (логотипы); если не влез в лимит — JPEG на белой подложке, качеством вниз
    const variants = isPng
      ? [['image/png', undefined, false], ['image/jpeg', 0.88, true], ['image/jpeg', 0.72, true], ['image/jpeg', 0.55, true]]
      : [['image/jpeg', 0.9, true], ['image/jpeg', 0.75, true], ['image/jpeg', 0.6, true]];
    for (const [type, quality, bg] of variants) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (bg) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL(type, quality);
      if (dataUrl.length <= limit) return { dataUrl, width, height };
    }
    throw new Error('Картинку не удалось уменьшить до лимита — обрежьте её или возьмите другую');
  } finally {
    URL.revokeObjectURL(url);
  }
}
