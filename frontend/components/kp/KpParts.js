// Карточки экранов конструктора КП: деньги, аналитика просмотров, история версий, уведомления
// о кнопках клиента. Значения и подписи приходят с сервера готовыми (ядро форматирует суммы,
// даты и длительности), здесь только раскладка — те же блоки, что в статическом зеркале.

export function StatusBadge({ status, label }) {
  return <span className={`st st-${status}`}>{label}</span>;
}

// «В ценах gifts.ru» + наценка = «В КП для клиента». Наценку видит только покупатель-продавец.
export function MoneyBlock({ prices }) {
  return (
    <div className="money">
      <div className="kv">
        <span>В ценах gifts.ru</span>
        <b>{prices.baseTotalLabel}</b>
      </div>
      {prices.markupPct ? (
        <div className="kv">
          <span>Наценка {prices.markupPct} %</span>
          <b>{prices.markupLabel}</b>
        </div>
      ) : null}
      <div className="grand">
        <span>В КП для клиента</span>
        <b>{prices.totalLabel}</b>
      </div>
    </div>
  );
}

// Нажатие клиента по ссылке: «Согласовано» / «Запрос заказа», кто и что написал
export function CtaCard({ cta }) {
  return (
    <div className="notice">
      <p>
        <b>{cta.actionLabel}</b>
        {' — '}
        {cta.name}
        {cta.comment ? <>: «{cta.comment}»</> : null}
        <br />
        <span className="muted small">
          {cta.atLabel} · {cta.email}
        </span>
      </p>
    </div>
  );
}

// Уведомление в списке «Мои КП»: то же нажатие, но с кнопкой «Открыть» и номером предложения
export function NoticeItem({ notice, onOpen }) {
  return (
    <div className="notice">
      <p>
        <b>{notice.actionLabel}</b>
        {' — '}
        {notice.name}
        {notice.comment ? <>: «{notice.comment}»</> : null}
        <br />
        <span className="muted small">
          {notice.number || notice.title} · {notice.atLabel} · {notice.email}
        </span>
      </p>
      <button type="button" className="sm" onClick={onOpen}>
        Открыть
      </button>
    </div>
  );
}

// Аналитика: просмотры, время, докуда дочитали, время по позициям (полосы — относительно самой долгой)
export function AnalyticsBlock({ analytics, kind }) {
  if (kind !== 'final' && !analytics.views) return <p className="muted">Появится после публикации ссылки.</p>;
  if (!analytics.views) return <p className="muted">Ссылка отправлена — просмотров пока нет.</p>;
  const max = Math.max(1, ...analytics.items.map((i) => i.seconds));
  const bars = analytics.items.map((i) => (
    <div className="bar" key={i.position}>
      <span>{i.position}</span>
      <i style={{ width: `${Math.round((i.seconds / max) * 100)}%` }} />
      <em>{i.secondsLabel}</em>
    </div>
  ));
  return (
    <>
      <div className="rows">
        <div className="kv">
          <span>Просмотры</span>
          <b>
            {analytics.views} ({analytics.uniqueViewers} {analytics.uniqueViewersLabel})
          </b>
        </div>
        <div className="kv">
          <span>Всего смотрели</span>
          <b>{analytics.totalSecondsLabel}</b>
        </div>
        <div className="kv">
          <span>Дошли до позиции</span>
          <b>{analytics.maxItemLabel}</b>
        </div>
        {analytics.lastViewedAt ? <p className="muted small">Последний просмотр: {analytics.lastViewedAtLabel}</p> : null}
      </div>
      {bars.length ? <div className="bars">{bars}</div> : null}
      {analytics.cta.length ? (
        <div className="notices" style={{ marginTop: 12 }}>
          {analytics.cta.slice(0, 3).map((c) => (
            <CtaCard key={c.id} cta={c} />
          ))}
        </div>
      ) : null}
    </>
  );
}

// Дерево версий: черновик → итог → копия (черновик) → итог…; отступ — уровень, жирным — текущая
export function HistoryBlock({ history }) {
  if (!history.length) return <p className="muted">—</p>;
  return (
    <div className="hist">
      <ul>
        {history.map((e) => (
          <li key={e.id} className={e.current ? 'cur' : ''} style={{ paddingLeft: e.depth * 16 }}>
            <span className={`st ${e.kind === 'final' ? 'st-final' : 'st-draft'}`}>{e.kind === 'final' ? 'Итог' : 'Черновик'}</span>
            <span>
              {e.number ? e.number : <span className="muted">без номера</span>}
            </span>
            <span className="muted">
              {e.createdAtLabel}
              {e.changes.length ? ` · правок: ${e.changes.length}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
