// Счётчик просмотров публичной страницы КП. Тот же модуль работает в Next-прототипе (импорт)
// и в статической странице (встаёт при сборке); импортов нет — сеть получает функция post.
//
// Сигнал — раз в 15 секунд, пока вкладка видима: в фоне сигналов нет, значит фоновое время
// не считается (ядро ограничивает и интервал между сигналами — MAX_GAP_MS). Позиция считается
// показанной, если простояла в кадре не меньше секунды (IntersectionObserver). В сигнале
// отмечается позиция у линии чтения — какая часть документа сейчас перед глазами.
//
// post(events, { beacon }) — Promise; beacon: true значит «страница закрывается, отправь
// одним пакетом» (sendBeacon). Время и итоги считает ядро (summarizeEvents), а не этот модуль.

export function createKpTracker({ post, heartbeatMs = 15000, readLine = 0.6 }) {
  let buffer = [];
  let stopped = false;
  const shown = new Set();
  const timers = new Map();
  const observers = [];

  const push = (event) => {
    buffer.push({ ...event, at: new Date().toISOString() });
  };

  // Позиция у линии чтения: последняя, у которой верх выше линии, а низ ещё не ушёл.
  const currentItem = () => {
    const line = window.innerHeight * readLine;
    let current = null;
    document.querySelectorAll('[data-kp-item]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.top <= line && r.bottom > line) current = Number(el.dataset.kpItem);
    });
    return current;
  };

  // Возвращает Promise, который ломается, если «сеть» не приняла: фоновые отправки ошибку глотают,
  // кнопка клиента — нет (по ней страница решает, благодарить или показывать ошибку).
  const flush = (beacon) => {
    if (!buffer.length || stopped) return Promise.resolve();
    const batch = buffer;
    buffer = [];
    return Promise.resolve()
      .then(() => post(batch, { beacon }))
      .catch((error) => {
        // неудавшаяся отправка возвращается в буфер — уйдёт со следующим сигналом
        if (!beacon) buffer = [...batch, ...buffer].slice(-500);
        throw error;
      });
  };
  const quiet = (p) => p.catch(() => {});

  const tick = () => {
    if (stopped) return;
    if (document.visibilityState === 'visible') push({ t: 'hb', item: currentItem() });
    quiet(flush(false));
  };
  const timer = setInterval(tick, heartbeatMs);

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') quiet(flush(true));
  };
  const onPageHide = () => quiet(flush(true));
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  // Позиция в кадре секунду — событие «показана»; один раз за сеанс.
  const watch = (root) => {
    const nodes = (root ?? document).querySelectorAll('[data-kp-item]');
    if (!nodes.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = Number(entry.target.dataset.kpItem);
          if (entry.isIntersecting) {
            if (shown.has(n) || timers.has(n)) continue;
            timers.set(
              n,
              setTimeout(() => {
                timers.delete(n);
                shown.add(n);
                push({ t: 'item', item: n });
              }, 1000),
            );
          } else if (timers.has(n)) {
            clearTimeout(timers.get(n));
            timers.delete(n);
          }
        }
      },
      { threshold: 0.25 },
    );
    nodes.forEach((n) => io.observe(n));
    observers.push(io);
  };

  const download = (format) => {
    push({ t: 'download', format });
    return quiet(flush(false));
  };

  // Кнопка «Согласовать» / «Заказать»: уходит сразу, ошибка показывается клиенту. Отклонённое
  // ядром событие не повторяется — его исправит только новая отправка формы.
  const cta = (payload) => {
    push({ t: 'cta', ...payload, consent: true });
    return flush(false).catch((error) => {
      buffer = buffer.filter((ev) => ev.t !== 'cta');
      throw error;
    });
  };

  const stop = () => {
    if (stopped) return;
    quiet(flush(true));
    stopped = true;
    clearInterval(timer);
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    observers.forEach((o) => o.disconnect());
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
  };

  push({ t: 'start' });
  quiet(flush(false));
  // потолок сеанса — как в ядре (MAX_SESSION_SECONDS): дальше сигналы не имеют смысла
  const cap = setTimeout(stop, 4 * 3600 * 1000);
  observers.push({ disconnect: () => clearTimeout(cap) });

  return { watch, download, cta, stop };
}

// Идентификатор сеанса просмотра: случайный, без данных о человеке — связывает события одного
// открытия страницы. Формат допускается ядром (CAB_SESSION_ID).
export function newSessionId() {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
