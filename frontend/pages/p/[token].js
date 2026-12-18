import { useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { KpDialog, KpPage, KpUiProvider, kpMessage, useKpUi } from '../../components/kp/KpUi';
import { createKpTracker, newSessionId } from '../../lib/kp-analytics';
import { openPrint, saveBlob } from '../../lib/kp-files';
import {
  fetchProposalCover,
  fetchPublicProposal,
  fetchPublicProposalFile,
  fetchPublicProposalPrint,
  sendProposalEvents,
  unlockProposal,
} from '../../lib/api';

// Публичная страница КП — по ссылке-токену, без входа в кабинет: обложка → гейт (пароль или
// email из списка и согласие на обработку данных) → документ с кнопками «Согласовать» /
// «Заказать» и скачиваниями. Открытый доступ живёт в HttpOnly cookie бэкенда (12 часов):
// повторное открытие ссылки в тот же день документа не спрашивает. Просмотры, прокрутку и
// нажатия считает ядро — страница только шлёт события (frontend/lib/kp-analytics.js).

const FORMAT_LABEL = { pdf: 'PDF', xlsx: 'Excel', docx: 'Word' };
const CLOSED_TEXT = {
  revoked: 'Отправитель отозвал это предложение. За актуальной версией обратитесь к нему.',
  expired: 'Срок действия ссылки истёк. Попросите отправителя продлить её.',
  missing: 'Ссылка не найдена. Проверьте, что скопировали её целиком.',
};

// Кнопка клиента: форма с контактом и согласием, уходит одним событием cta
function CtaDialog({ action, tracker, onDismiss, onDone }) {
  const approve = action === 'approve';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    if (data.get('consent') !== 'on') {
      setError('Нужно согласие на обработку персональных данных.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await tracker.current.cta({
        action,
        comment: String(data.get('comment') ?? '').trim(),
        name: String(data.get('name') ?? '').trim(),
        email: String(data.get('email') ?? '').trim(),
      });
      onDone(action);
    } catch (err) {
      setError(kpMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <KpDialog className="dlg" labelledBy="kpCtaTitle" onDismiss={onDismiss}>
      <form className="inner" onSubmit={submit} noValidate>
        <h2 id="kpCtaTitle">{approve ? 'Согласовать предложение' : 'Заказать по предложению'}</h2>
        <p className="muted">
          {approve
            ? 'Отправитель увидит, что вы согласовали КП, и получит ваш контакт для следующих шагов.'
            : 'Запрос придёт отправителю как сигнал к оформлению заказа: менеджер свяжется с вами по этим данным.'}
        </p>
        {error ? (
          <div className="errbox" role="alert">
            {error}
          </div>
        ) : null}
        <label className="field">
          Ваше имя
          <input name="name" type="text" maxLength={200} autoComplete="name" required />
        </label>
        <label className="field">
          Email для ответа
          <input name="email" type="email" maxLength={255} autoComplete="email" required />
        </label>
        <label className="field">
          Комментарий
          <textarea name="comment" rows={3} maxLength={1000} placeholder="Необязательно: вопросы, сроки, бюджет" />
        </label>
        <label className="consent">
          <input type="checkbox" name="consent" /> Согласен на обработку персональных данных
        </label>
        <div className="acts">
          <button type="button" onClick={onDismiss}>
            Отмена
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Отправляем…' : 'Отправить'}
          </button>
        </div>
      </form>
    </KpDialog>
  );
}

function PublicProposal() {
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const { toast } = useKpUi();
  const [cover, setCover] = useState(null);
  const [doc, setDoc] = useState(null);
  const [closed, setClosed] = useState(null); // 'revoked' | 'expired' | 'missing'
  const [gateError, setGateError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cta, setCta] = useState(null); // 'approve' | 'order' — открыт диалог
  const [done, setDone] = useState(null); // 'approve' | 'order' — кнопка уже нажата
  const paperRef = useRef(null);
  const tracker = useRef(null);

  // Ссылка закрыта (отозвана, истекла) — больше не открывается ни с каким паролем
  const closeWith = (status) => {
    if (status === 'revoked' || status === 'expired' || status === 'missing') setClosed(status);
  };

  useEffect(() => {
    if (!router.isReady || !token) return undefined;
    let alive = true;
    setCover(null);
    setDoc(null);
    setClosed(null);
    setGateError('');
    setLoadError('');
    setDone(null);
    (async () => {
      try {
        const cv = await fetchProposalCover(token);
        if (!alive) return;
        setCover(cv);
        if (cv.status !== 'active') {
          closeWith(cv.status);
          return;
        }
        // доступ мог остаться с прошлого открытия (cookie на 12 часов) — тогда сразу документ
        try {
          const d = await fetchPublicProposal(token);
          if (alive) setDoc(d);
        } catch {
          /* доступа нет — покажем гейт */
        }
      } catch (e) {
        if (alive) setLoadError(kpMessage(e));
      }
    })();
    return () => {
      alive = false;
      tracker.current?.stop();
      tracker.current = null;
    };
  }, [router.isReady, token]);

  // Счётчик — на смонтированном документе: сигнал раз в 15 секунд, пока вкладка видима
  useEffect(() => {
    if (!doc || tracker.current) return undefined;
    const sid = newSessionId();
    const created = createKpTracker({
      post: (events, { beacon }) => sendProposalEvents(token, sid, events, { keepalive: beacon }),
    });
    created.watch(paperRef.current);
    tracker.current = created;
    return () => {
      created.stop();
      tracker.current = null;
    };
  }, [doc, token]);

  const passwordMode = cover?.accessMode === 'password';
  const unlock = async (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setGateError('');
    try {
      await unlockProposal(
        token,
        passwordMode ? { password: String(data.get('password') ?? '') } : { email: String(data.get('email') ?? '').trim(), consent: data.get('consent') === 'on' },
      );
      setDoc(await fetchPublicProposal(token));
    } catch (err) {
      const r = err.data;
      if (r?.status === 'revoked' || r?.status === 'expired') {
        closeWith(r.status);
      } else if (r?.status === 'wrong') {
        setGateError(
          passwordMode ? `Неверный пароль. Осталось попыток: ${r.attemptsLeft}.` : `Этот email не в списке получателей. Осталось попыток: ${r.attemptsLeft}.`,
        );
      } else if (r?.status === 'locked') {
        setGateError(`Слишком много попыток. Попробуйте через ${r.retryAfterMin} мин.`);
      } else {
        setGateError(kpMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  // Файлы — с сервера; PDF без Chromium на сервере — печать браузером («Сохранить как PDF»)
  const download = async (format) => {
    try {
      await tracker.current?.download(format);
      if (format === 'pdf') {
        try {
          saveBlob(await fetchPublicProposalFile(token, 'pdf'));
          return;
        } catch (e) {
          if (e.status !== 503) throw e;
        }
        openPrint(await fetchPublicProposalPrint(token));
        return;
      }
      saveBlob(await fetchPublicProposalFile(token, format));
    } catch (e) {
      toast(kpMessage(e), true);
    }
  };

  const pageTitle = doc ? `${doc.title}${doc.number ? ` № ${doc.number}` : ''}` : 'Коммерческое предложение';

  let body;
  if (closed) {
    body = (
      <div className="gate" style={{ marginTop: 'clamp(12px, 14vh, 120px)' }}>
        <h1>Предложение недоступно</h1>
        <p className="muted">{CLOSED_TEXT[closed]}</p>
      </div>
    );
  } else if (loadError) {
    body = (
      <div className="gate" style={{ marginTop: 'clamp(12px, 14vh, 120px)' }}>
        <h1>Не удалось открыть предложение</h1>
        <p className="muted">{loadError}</p>
        <div className="acts">
          <button type="button" className="primary" onClick={() => router.reload()}>
            Повторить
          </button>
        </div>
      </div>
    );
  } else if (!cover) {
    body = <div className="gate" style={{ marginTop: 'clamp(12px, 14vh, 120px)' }}><p className="muted">Открываем…</p></div>;
  } else if (!doc) {
    body = (
      <div className="gate">
        <span className="pc-num">
          {cover.number ?? ''} · от {cover.dateLabel}
        </span>
        <h1>{cover.title}</h1>
        <p className="muted">
          От {cover.brand} · {cover.positions} {cover.positionsLabel} с ценами и нанесением
        </p>
        <form onSubmit={unlock}>
          {passwordMode ? (
            <label className="field">
              Пароль из письма
              <input type="password" name="password" autoComplete="off" required />
            </label>
          ) : (
            <>
              <label className="field">
                Ваш email — тот, что указал отправитель
                <input type="email" name="email" autoComplete="email" required />
              </label>
              <label className="consent">
                <input type="checkbox" name="consent" required /> Согласен на обработку персональных данных
              </label>
            </>
          )}
          {gateError ? (
            <div className="errbox" role="alert">
              {gateError}
            </div>
          ) : null}
          <button className="primary" type="submit" disabled={busy}>
            {busy ? 'Открываем…' : 'Открыть предложение'}
          </button>
        </form>
      </div>
    );
  } else {
    body = (
      <div className="pub">
        <div className="pub-top">
          <p>
            <b>{cover.brand ?? ''}</b> · {doc.title}
            {doc.number ? ` № ${doc.number}` : ''}
          </p>
          <p className="muted">
            Открыто по ссылке{doc.expiresLabel ? ` · ${doc.expiresLabel}` : ''}
            {doc.viewer ? ` · вы ${doc.viewer}` : ''}
          </p>
        </div>
        <main className="pub-main">
          <div className="wrap">
            <div className="paper" ref={paperRef} dangerouslySetInnerHTML={{ __html: doc.html }} />
            <p className="muted" style={{ margin: '12px auto 0', textAlign: 'center', maxWidth: '70ch' }}>
              Просмотры и нажатия записываются: отправитель увидит их в аналитике. Документ не меняется — цены внесены на дату формирования.
            </p>
          </div>
        </main>
        <div className="ctabar">
          {done ? (
            <div className="done">
              <b>{done === 'approve' ? 'Спасибо, предложение согласовано' : 'Спасибо, запрос отправлен'}</b>
              <p>Отправитель получил уведомление и свяжется с вами.</p>
            </div>
          ) : (
            <>
              <button type="button" className="primary" onClick={() => setCta('approve')}>
                Согласовать
              </button>
              <button type="button" onClick={() => setCta('order')}>
                Заказать
              </button>
            </>
          )}
          <span className="muted small">Скачать:</span>
          {Object.keys(FORMAT_LABEL).map((f) => (
            <button type="button" key={f} className="sm" onClick={() => download(f)}>
              {FORMAT_LABEL[f]}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <KpPage>
      <Head>
        <title>{pageTitle}</title>
      </Head>
      {doc ? <style dangerouslySetInnerHTML={{ __html: doc.css }} /> : null}
      {body}
      {cta ? (
        <CtaDialog
          key={cta}
          action={cta}
          tracker={tracker}
          onDismiss={() => setCta(null)}
          onDone={(action) => {
            setCta(null);
            setDone(action);
          }}
        />
      ) : null}
    </KpPage>
  );
}

export default function PublicProposalPage() {
  return (
    <KpUiProvider>
      <PublicProposal />
    </KpUiProvider>
  );
}
