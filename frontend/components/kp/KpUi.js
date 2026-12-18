import { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createRichEditor } from '../../lib/rich-editor';

// Общие детали экранов коммерческих предложений: обёртка области стилей, уведомление-плашка,
// диалоги на <dialog>, подтверждение действия и rich-редактор для React. Внешний вид —
// styles/kp.css (область .kp-app), те же детали, что у статического зеркала (web/proposal.html).

const KpUiContext = createContext(null);

// Сообщение ошибки — то, что сформулировало ядро (CabinetError → {error} в ответе сервера)
export const kpMessage = (e) => (e && typeof e.message === 'string' && e.message ? e.message : String(e ?? 'Неизвестная ошибка'));

// Обёртка области стилей КП; сюда же попадает плашка-уведомление, чтобы держать её правила
// в той же области. Шапка сайта (components/Header) — снаружи, её Tailwind-классы не попадают
// под правила .kp-app.
export function KpPage({ className = '', children }) {
  return (
    <div className={'kp-app' + (className ? ' ' + className : '')}>
      {children}
      <KpToast />
    </div>
  );
}

export function KpEmpty({ title, children }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

// ---- уведомление-плашка ----

function KpToast() {
  const { state, done } = useContext(KpUiContext);
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!state || !el) return undefined;
    // popover поднимает плашку в верхний слой — поверх открытой шторки редактора
    let opened = false;
    if (typeof el.showPopover === 'function') {
      try {
        el.showPopover();
        opened = true;
      } catch {
        /* уже открыта или браузер не поднял — плашка останется обычным элементом */
      }
    }
    const timer = setTimeout(() => {
      if (opened && el.matches(':popover-open')) el.hidePopover();
      done();
    }, state.isError ? 6000 : 2600);
    return () => {
      clearTimeout(timer);
      if (opened && el.matches(':popover-open')) el.hidePopover();
    };
  }, [state, done]);
  return (
    <div ref={ref} popover="auto" className={state ? 'toast on' + (state.isError ? ' err' : '') : 'toast'} role="status" aria-live="polite">
      {state ? state.text : ''}
    </div>
  );
}

export function KpUiProvider({ children }) {
  const [state, setState] = useState(null); // { text, isError, key }
  const toast = useCallback((text, isError = false) => setState({ text: String(text), isError, key: Date.now() }), []);
  const done = useCallback(() => setState(null), []);
  const value = useMemo(() => ({ toast, state, done }), [toast, state, done]);
  return <KpUiContext.Provider value={value}>{children}</KpUiContext.Provider>;
}

// toast(text, isError) — короткое сообщение внизу экрана; ошибка держится дольше.
export function useKpUi() {
  const ctx = useContext(KpUiContext);
  if (!ctx) throw new Error('useKpUi должен использоваться внутри <KpUiProvider>');
  return ctx;
}

// ---- диалоги ----

// Диалог на <dialog>.showModal(): браузер сам держит фокус внутри, закрывает по Esc и затемняет
// страницу. Размонтирование компонента закрывает диалог; Esc и кнопки идут через onDismiss.
export function KpDialog({ className, labelledBy, onDismiss, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, []);
  const onCancel = (e) => {
    e.preventDefault();
    onDismiss();
  };
  return (
    <dialog ref={ref} className={className} aria-labelledby={labelledBy} onCancel={onDismiss ? onCancel : undefined}>
      {children}
    </dialog>
  );
}

// Подтверждение действия: const { ask, dialog } = useAsk(); if (await ask(…)) {…}; в разметке — {dialog}.
export function useAsk() {
  const [req, setReq] = useState(null);
  const resolver = useRef(null);
  const ask = useCallback(
    (title, text, okLabel) =>
      new Promise((resolve) => {
        resolver.current = resolve;
        setReq({ title, text, okLabel: okLabel || 'Да' });
      }),
    [],
  );
  const finish = useCallback((yes) => {
    setReq(null);
    const resolve = resolver.current;
    resolver.current = null;
    if (resolve) resolve(yes);
  }, []);
  const dialog = req ? (
    <KpDialog className="dlg" labelledBy="kpAskTitle" onDismiss={() => finish(false)}>
      <div className="inner">
        <h2 id="kpAskTitle">{req.title}</h2>
        <p>{req.text}</p>
        <div className="acts">
          <button type="button" onClick={() => finish(false)}>
            Отмена
          </button>
          <button type="button" className="primary" onClick={() => finish(true)}>
            {req.okLabel}
          </button>
        </div>
      </div>
    </KpDialog>
  ) : null;
  return { ask, dialog };
}

// ---- rich-редактор ----

// Редактор текста (frontend/lib/rich-editor.js) в React: создаётся при монтировании и уничтожается
// при закрытии шторки. Перерисовки родителя поле не трогают — иначе сбивался бы курсор; поэтому
// doc и label читаются один раз, при создании. Через ref: set — сброс к источнику, commit —
// отправить набранное немедленно (шторку закрывают, не дожидаясь задержки).
export const RichField = forwardRef(function RichField({ doc, label, onChange }, ref) {
  const box = useRef(null);
  const editor = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const initial = useRef({ doc, label });
  useImperativeHandle(
    ref,
    () => ({
      set: (next) => editor.current?.set(next),
      focus: () => editor.current?.focus(),
      commit: () => {
        const current = editor.current;
        if (current) onChangeRef.current(current.get());
      },
    }),
    [],
  );
  useEffect(() => {
    const created = createRichEditor(box.current, { ...initial.current, onChange: (value) => onChangeRef.current(value) });
    editor.current = created;
    // фокус в текст — после того, как диалог откроется (его эффект выполняется позже этого)
    const focusTimer = setTimeout(() => created.focus(), 0);
    return () => {
      clearTimeout(focusTimer);
      created.destroy();
      editor.current = null;
    };
  }, []);
  return <div ref={box} />;
});
