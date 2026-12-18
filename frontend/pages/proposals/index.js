import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Header from '../../components/Header';
import { KpEmpty, KpPage, KpUiProvider, kpMessage, useAsk, useKpUi } from '../../components/kp/KpUi';
import { NoticeItem, StatusBadge } from '../../components/kp/KpParts';
import { useCustomer } from '../../context/CustomerContext';
import { fetchProposals, proposalAction, readProposalNotices } from '../../lib/api';

// «Мои КП» — черновики и итоговые предложения покупателя: статусы, ссылки для клиента, просмотры
// и уведомления о кнопках клиента («Согласовать» / «Заказать»). Состав, суммы и подписи —
// с сервера; страница показывает список и запускает действия (копия в черновик, отзыв ссылки).

function Proposals() {
  const router = useRouter();
  const { customerId, isLoaded } = useCustomer();
  const { toast } = useKpUi();
  const { ask, dialog } = useAsk();
  const [data, setData] = useState(null); // { items, countLabel, notices }
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!customerId) return null;
    return fetchProposals(customerId);
  }, [customerId]);

  useEffect(() => {
    setData(null);
    setError(null);
    if (!isLoaded) return undefined;
    let alive = true;
    load()
      .then((list) => {
        if (alive && list) setData(list);
      })
      .catch((e) => {
        if (alive) setError(kpMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [isLoaded, load]);

  // Действие и обновление списка одним заходом; отказ ядра — сообщением
  const run = async (fn, okText) => {
    setBusy(true);
    try {
      await fn();
      if (okText) toast(okText);
      const list = await load();
      if (list) setData(list);
    } catch (e) {
      toast(kpMessage(e), true);
    } finally {
      setBusy(false);
    }
  };
  const retry = () => {
    setError(null);
    load()
      .then((list) => {
        if (list) setData(list);
      })
      .catch((e) => setError(kpMessage(e)));
  };

  const copyDraft = (id) => run(() => proposalAction(customerId, id, 'copy'), 'Черновик-копия готова: правьте и зафиксируйте заново');
  const copyLink = async (p) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/p/${p.link.token}`);
      toast('Ссылка скопирована');
    } catch {
      toast('Браузер не разрешил копирование — откройте КП и скопируйте ссылку из поля', true);
    }
  };
  const revoke = async (p) => {
    const yes = await ask('Отозвать ссылку?', 'Клиент больше не откроет предложение по этой ссылке. Само КП остаётся в кабинете.', 'Отозвать');
    if (yes) await run(() => proposalAction(customerId, p.id, 'revoke', { publicationId: p.link.id }), 'Ссылка отозвана');
  };

  let body = <p className="muted">Загружаем…</p>;
  if (isLoaded && !customerId) {
    body = (
      <KpEmpty title="Выберите клиента">
        <p className="muted">Входа в кабинет в прототипе нет — клиент выбирается в шапке. У каждого покупателя свои КП.</p>
      </KpEmpty>
    );
  } else if (isLoaded && error) {
    body = (
      <div className="errbox" role="alert">
        {error}{' '}
        <button type="button" className="sm" onClick={retry}>
          Повторить
        </button>
      </div>
    );
  } else if (data) {
    const items = data.items;
    const unread = data.notices.filter((n) => !n.read);
    const cards = items.map((p) => {
      const acts = [
        <Link key="open" className="primary" href={`/proposals/${p.id}`}>
          Открыть
        </Link>,
      ];
      if (p.kind === 'final') {
        acts.push(
          <button key="copy" type="button" disabled={busy} onClick={() => copyDraft(p.id)}>
            Скопировать в черновик
          </button>,
        );
      }
      if (p.link) {
        acts.push(
          <button key="link" type="button" onClick={() => copyLink(p)}>
            Скопировать ссылку
          </button>,
          <button key="revoke" type="button" className="danger" disabled={busy} onClick={() => revoke(p)}>
            Отозвать
          </button>,
        );
      }
      return (
        <article className="pcard" key={p.id}>
          <div>
            <div className="pc-head">
              <StatusBadge status={p.status} label={p.statusLabel} />
              <span className="pc-num">{p.number || 'Черновик'}</span>
              <span className="muted small">изменено {p.updatedAtLabel}</span>
            </div>
            <h3 className="pc-title">{p.title}</h3>
            <p className="pc-meta">
              {p.recipient ? `Кому: ${p.recipient} · ` : ''}
              {p.items} {p.itemsLabel} · {p.qtyLabel} · шаблон «{p.templateName}»
            </p>
            {p.views || p.cta ? (
              <p className="pc-meta">
                Просмотров: {p.views}
                {p.lastViewedAt ? `, последний ${p.lastViewedAtLabel}` : ''}
                {p.cta ? ` · клиент нажал кнопку: ${p.cta}` : ''}
              </p>
            ) : null}
          </div>
          <div>
            <span className="pc-money">{p.totalLabel}</span>
            <span className="pc-mark">{p.markupPct ? `наценка ${p.markupPct} %` : 'цены gifts.ru'}</span>
          </div>
          <div className="pc-acts">{acts}</div>
        </article>
      );
    });
    const notices = unread.length ? (
      <div className="notices">
        {unread.slice(0, 6).map((n) => (
          <NoticeItem key={n.id} notice={n} onOpen={() => router.push(`/proposals/${n.proposalId}`)} />
        ))}
        <button type="button" className="sm" disabled={busy} onClick={() => run(() => readProposalNotices(customerId, 'all'))}>
          Отметить прочитанными
        </button>
      </div>
    ) : null;
    body = (
      <>
        {notices}
        <div className="top">
          <div>
            <h2>{items.length ? data.countLabel : 'Пока пусто'}</h2>
            <p className="muted">Новое КП собирается из корзины: цены и нанесение считает движок условий.</p>
          </div>
          <div className="acts">
            <Link className="primary" href="/proposals/new">
              Новое из корзины
            </Link>
          </div>
        </div>
        {items.length ? (
          <div className="cards">{cards}</div>
        ) : (
          <KpEmpty title="Первое предложение">
            <p className="muted">Соберите корзину в каталоге — или положите демо-корзину из пяти позиций с разными техниками нанесения.</p>
            <div className="acts" style={{ justifyContent: 'center' }}>
              <Link className="primary" href="/proposals/new">
                Новое из корзины
              </Link>
              <Link href="/">В каталог</Link>
            </div>
          </KpEmpty>
        )}
      </>
    );
  }

  return (
    <>
      <Header title="Мои КП" subtitle="Черновики и итоговые предложения: правки, публикация ссылки для клиента, аналитика просмотров." />
      <KpPage>
        <main className="band">
          <div className="wrap">{body}</div>
        </main>
        {dialog}
      </KpPage>
    </>
  );
}

export default function ProposalsPage() {
  return (
    <KpUiProvider>
      <Proposals />
    </KpUiProvider>
  );
}
