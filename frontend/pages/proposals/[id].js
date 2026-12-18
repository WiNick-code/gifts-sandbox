import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Header from '../../components/Header';
import { KpDialog, KpEmpty, KpPage, KpUiProvider, RichField, kpMessage, useAsk, useKpUi } from '../../components/kp/KpUi';
import { AnalyticsBlock, HistoryBlock, MoneyBlock, StatusBadge } from '../../components/kp/KpParts';
import { useCustomer } from '../../context/CustomerContext';
import { readImageFile } from '../../lib/rich-editor';
import { openPrint, saveBlob } from '../../lib/kp-files';
import {
  fetchProposal,
  fetchProposalAnalytics,
  fetchProposalFile,
  fetchProposalHistory,
  fetchProposalPrint,
  proposalAction,
  saveProposalOverrides,
  saveProposalSettings,
  uploadProposalImage,
} from '../../lib/api';

// Конструктор КП: документ слева (тот же HTML, что уйдёт клиенту, с помеченными блоками),
// панели справа — состояние, шаблон, оформление, ссылка для клиента, аналитика, история.
// Клик по блоку открывает шторку правки: текст, rich-текст или картинка (из карточки или своя).
// Сервер считает цены и собирает документ; каждая правка сохраняется сразу и возвращает
// свежий вид. Итог — только чтение и действия.

const FORMAT_LABEL = { pdf: 'PDF', xlsx: 'Excel', docx: 'Word' };
const fieldLabel = (f) => (f.key.startsWith('item.') ? `Позиция: ${f.label.toLowerCase()}` : f.label);
const resetLabel = (f) =>
  f.key === 'seller.contacts'
    ? 'Сбросить к контактам продавца'
    : f.key === 'doc.intro'
      ? 'Сбросить к стандартному тексту'
      : f.key === 'doc.terms'
        ? 'Сбросить к стандартным условиям'
        : /\.(description|name|image)$/.test(f.key)
          ? 'Сбросить к карточке товара'
          : 'Сбросить';
const skuOfField = (f) => (f.images ?? []).find((i) => i.sku)?.sku ?? null;
const sourceText = (f) => (typeof f.source === 'string' ? f.source : '');

// Отложенное сохранение: правки копятся, пока печатают, и уходят одним запросом. Поля панели
// делят один таймер, поэтому разные ключи объединяются, а не вытесняют друг друга.
function debounced(fn, ms) {
  let timer = null;
  let pending = null;
  const fire = () => {
    const patch = pending;
    pending = null;
    if (patch) fn(patch);
  };
  const call = (patch) => {
    pending = { ...(pending ?? {}), ...patch };
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fire();
    }, ms);
  };
  call.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    fire();
  };
  return call;
}

// Отложенная последняя версия функции: сама функция меняется при каждой отрисовке, таймер — нет
function useDebounced(fn, ms) {
  const ref = useRef(fn);
  ref.current = fn;
  const call = useMemo(() => debounced((patch) => ref.current(patch), ms), [ms]);
  useEffect(() => () => call.flush(), [call]);
  return call;
}

// «Оформление»: заголовок, получатель, срок, наценка. Поля несинхронизируемые — серверный ответ
// не перебивает то, что набирают; компонент пересоздаётся при смене версии (key у родителя).
function SettingsCard({ view, saveSoon, titleRef, personRef }) {
  const t = view.settings;
  const editable = view.canEdit;
  const number = (raw, min, max) => (raw !== '' && Number.isFinite(Number(raw)) && Number(raw) >= min && Number(raw) <= max ? Number(raw) : null);
  return (
    <section className="card">
      <h2>Оформление</h2>
      <label className="field">
        Заголовок
        <input ref={titleRef} type="text" maxLength={500} defaultValue={t.title} disabled={!editable} onChange={(e) => saveSoon({ title: e.target.value })} />
      </label>
      <div className="two">
        <label className="field">
          Кому — компания
          <input
            type="text"
            maxLength={200}
            placeholder="ООО «Пример»"
            defaultValue={t.recipientCompany}
            disabled={!editable}
            onChange={(e) => saveSoon({ recipientCompany: e.target.value })}
          />
        </label>
        <label className="field">
          Кому — контактное лицо
          <input
            ref={personRef}
            type="text"
            maxLength={200}
            placeholder="Имя Отчество"
            defaultValue={t.recipientPerson}
            disabled={!editable}
            onChange={(e) => saveSoon({ recipientPerson: e.target.value })}
          />
        </label>
      </div>
      <div className="two">
        <label className="field">
          Срок действия, дней
          <input
            type="number"
            min="1"
            max="365"
            defaultValue={t.validityDays}
            disabled={!editable}
            onChange={(e) => {
              const n = number(e.target.value, 1, 365);
              if (n !== null) saveSoon({ validityDays: n });
            }}
          />
        </label>
        <label className="field">
          Наценка, %
          <input
            type="number"
            min="0"
            max="1000"
            step="0.5"
            defaultValue={t.markupPct ?? view.seller.defaultMarkupPct}
            disabled={!editable || view.seller.kind !== 'buyer'}
            onChange={(e) => {
              const n = number(e.target.value, 0, 1000);
              if (n !== null) saveSoon({ markupPct: n });
            }}
          />
        </label>
      </div>
      <p className="muted small" style={{ margin: '8px 0 0' }}>
        Цены действительны до {view.prices.validUntilLabel}.
      </p>
      <MoneyBlock prices={view.prices} />
      {view.seller.kind === 'gifts' ? (
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          Корпоративному клиенту предложение идёт от gifts.ru с ценами без наценки.
        </p>
      ) : null}
    </section>
  );
}

function Editor() {
  const router = useRouter();
  const proposalId = typeof router.query.id === 'string' ? router.query.id : '';
  const { customerId, isLoaded } = useCustomer();
  const { toast } = useKpUi();
  const { ask, dialog } = useAsk();

  const [view, setView] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(null); // { status, message }
  const [saveState, setSaveState] = useState('');
  const [selected, setSelected] = useState(null); // ключ блока в шторке
  const [pubMode, setPubMode] = useState('password');
  const [pubDays, setPubDays] = useState(30);
  const [busy, setBusy] = useState(false);

  const paperRef = useRef(null);
  const titleRef = useRef(null);
  const personRef = useRef(null);
  const richRef = useRef(null);
  const textRef = useRef(null);
  const passwordRef = useRef(null);
  const emailsRef = useRef(null);
  // Изменения уходят строго по очереди — порядок на сервере равен порядку правок; ответ
  // устаревшего запроса (ушли с экрана, сменился клиент) не применяется.
  const chain = useRef(Promise.resolve());
  const generation = useRef(0);

  const enqueue = useCallback((fn) => {
    const next = chain.current.then(fn, fn);
    chain.current = next.catch(() => {});
    return next;
  }, []);

  const fetchExtras = useCallback(
    async (g) => {
      const [a, h] = await Promise.all([fetchProposalAnalytics(customerId, proposalId), fetchProposalHistory(customerId, proposalId)]);
      if (g === generation.current) {
        setAnalytics(a);
        setHistory(h);
      }
    },
    [customerId, proposalId],
  );

  useEffect(() => {
    if (!router.isReady || !isLoaded) return undefined;
    const g = ++generation.current;
    setView(null);
    setAnalytics(null);
    setHistory(null);
    setError(null);
    setSelected(null);
    setSaveState('');
    if (!customerId || !proposalId) return undefined;
    fetchProposal(customerId, proposalId)
      .then(async (v) => {
        if (g !== generation.current) return;
        setView(v);
        await fetchExtras(g);
      })
      .catch((e) => {
        if (g === generation.current) setError({ status: e.status, message: kpMessage(e) });
      });
    return undefined;
  }, [router.isReady, isLoaded, customerId, proposalId, fetchExtras]);

  const fieldOf = (key) => (view && key ? view.doc.fields.find((f) => f.key === key) ?? null : null);

  // ---- сохранение правок и настроек: ответ — свежий вид, состояние — в рабочей панели ----
  const send = useCallback(
    async (request, onDone) => {
      const g = generation.current;
      setSaveState('Сохраняем…');
      try {
        const result = await enqueue(request);
        if (g !== generation.current) return null;
        onDone?.(result);
        setSaveState('Сохранено');
        return result;
      } catch (e) {
        if (g === generation.current) {
          setSaveState('Не сохранено');
          toast(kpMessage(e), true);
        }
        return null;
      }
    },
    [enqueue, toast],
  );
  const patch = useCallback(
    (p) =>
      send(
        () => saveProposalOverrides(customerId, proposalId, p),
        (v) => setView(v),
      ),
    [send, customerId, proposalId],
  );
  const saveSettingsPatch = useCallback(
    (p) =>
      send(
        () => saveProposalSettings(customerId, proposalId, p),
        (v) => setView(v),
      ),
    [send, customerId, proposalId],
  );
  const patchSoon = useDebounced(patch, 300);
  const settingsSoon = useDebounced(saveSettingsPatch, 350);

  // ---- шторка правки блока ----
  const openEditor = (key) => {
    if (!view?.canEdit) return;
    const field = fieldOf(key);
    if (!field) {
      // заголовок и получатель — настройки документа, а не текст: ведём к полю в панели
      const el = key === 'doc.title' ? titleRef.current : personRef.current;
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.focus({ preventScroll: true });
      }
      return;
    }
    setSelected(key);
  };
  const onPaperClick = (e) => {
    const block = e.target.closest('[data-kp-block]');
    if (!block || !view?.canEdit) return;
    e.preventDefault();
    openEditor(block.dataset.kpBlock);
  };
  const closeEditor = () => {
    // набранное в момент закрытия уходит сразу, а не с таймером
    richRef.current?.commit();
    if (textRef.current) patch({ [selected]: textRef.current.value.trim() || null });
    patchSoon.flush();
    setSelected(null);
  };
  const resetField = () => {
    const field = fieldOf(selected);
    if (!field) return;
    patch({ [selected]: null });
    if (field.type === 'rich') richRef.current?.set(field.source);
    if (field.type === 'text' && textRef.current) textRef.current.value = sourceText(field);
  };
  const pickImage = (ref) => patch({ [selected]: ref });
  const uploadImage = async (file) => {
    const field = fieldOf(selected);
    if (!file || !field) return;
    const g = generation.current;
    try {
      const img = await readImageFile(file);
      const uploaded = await enqueue(() =>
        uploadProposalImage(customerId, proposalId, { dataUrl: img.dataUrl, sku: skuOfField(field), alt: 'Загрузка покупателя' }),
      );
      if (g !== generation.current) return;
      setView(uploaded.view);
      await patch({ [selected]: uploaded.image.ref });
    } catch (e) {
      if (g === generation.current) toast(kpMessage(e), true);
    }
  };

  // выделение выбранного блока — на серверном HTML документа
  useEffect(() => {
    const root = paperRef.current;
    if (!root) return;
    root
      .querySelectorAll('[data-kp-block]')
      .forEach((el) => el.classList.toggle('kp-selected', Boolean(selected) && el.dataset.kpBlock === selected));
  }, [view, selected]);

  // ---- действия: фиксация, копия, публикация, отзыв ----
  const act = async (name, extra, ok) => {
    const g = generation.current;
    setBusy(true);
    try {
      const v = await enqueue(() => proposalAction(customerId, proposalId, name, extra));
      if (g !== generation.current) return null;
      setView(v);
      setSelected(null);
      await fetchExtras(g);
      if (ok) ok(v);
      return v;
    } catch (e) {
      if (g === generation.current) toast(kpMessage(e), true);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const finalize = async () => {
    const yes = await ask(
      'Зафиксировать КП?',
      'Черновик станет итоговым: присвоится номер, цены и правки зафиксируются. Изменения — через копию в черновик.',
      'Зафиксировать',
    );
    if (yes) await act('finalize', {}, () => toast('КП зафиксировано — можно публиковать ссылку'));
  };
  const copy = async () => act('copy', {}, () => toast('Черновик-копия готова: правьте и зафиксируйте заново'));
  const publish = async () => {
    const access = { mode: pubMode, expiresDays: pubDays };
    if (pubMode === 'password') access.password = passwordRef.current?.value ?? '';
    else access.emails = (emailsRef.current?.value ?? '')
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await act('publish', access, (v) => v.publication && toast(`Ссылка готова: ${window.location.origin}/p/${v.publication.token}`));
  };
  const revokeCurrent = async () => {
    const p = view?.publication;
    if (!p) return;
    const yes = await ask('Отозвать ссылку?', 'Клиент больше не откроет предложение по этой ссылке. Само КП остаётся в кабинете.', 'Отозвать');
    if (yes) await act('revoke', { publicationId: p.id }, () => toast('Ссылка отозвана'));
  };
  const copyLink = async () => {
    const p = view?.publication;
    if (!p) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/p/${p.token}`);
      toast('Ссылка скопирована');
    } catch {
      toast('Браузер не разрешил копирование — выделите ссылку в поле и скопируйте вручную', true);
    }
  };

  // ---- файлы: Excel и Word с сервера; PDF — файл, а без Chromium на сервере — печать браузером ----
  const exportFile = async (format) => {
    try {
      if (format === 'pdf') {
        try {
          saveBlob(await fetchProposalFile(customerId, proposalId, 'pdf'));
          return;
        } catch (e) {
          if (e.status !== 503) throw e;
        }
        openPrint(await fetchProposalPrint(customerId, proposalId));
        return;
      }
      saveBlob(await fetchProposalFile(customerId, proposalId, format));
    } catch (e) {
      toast(kpMessage(e), true);
    }
  };

  const v = view;
  const field = selected ? fieldOf(selected) : null;
  const head = (title, subtitle) => <Header title={title} subtitle={subtitle} backHref="/proposals" backLabel="← Мои КП" />;

  if (error) {
    return (
      <>
        {head('КП не найдено', '')}
        <KpPage>
          <main className="band">
            <div className="wrap">
              <KpEmpty title={error.status === 404 ? 'Такого предложения нет' : 'Предложение недоступно'}>
                <p className="muted">{error.message}</p>
                <Link className="primary" href="/proposals">
                  Мои КП
                </Link>
              </KpEmpty>
            </div>
          </main>
        </KpPage>
      </>
    );
  }
  if (!v) {
    return (
      <>
        {head('КП', '')}
        <KpPage>
          <main className="band">
            <div className="wrap">
              {isLoaded && !customerId ? (
                <KpEmpty title="Выберите клиента">
                  <p className="muted">КП принадлежит покупателю: сначала выберите клиента в шапке.</p>
                </KpEmpty>
              ) : (
                <p className="muted">Загружаем…</p>
              )}
            </div>
          </main>
        </KpPage>
      </>
    );
  }

  const t = v.settings;
  const editable = v.canEdit;
  const publicUrl = `${window.location.origin}/p/${v.publication?.token ?? ''}`;
  // Действующая ссылка показывается и у черновика-копии: она ведёт на прежний итог, пока его
  // не отозвали или не опубликовали заново.
  const publicationCard = v.publication ? (
      <section className="card">
        <h2>Ссылка для клиента</h2>
        <p className="muted">
          {v.publication.accessLabel} · {v.publication.expiresLabel}
          {v.publication.current ? '' : ' · ведёт на предыдущую итоговую версию'}
        </p>
        <div className="linkrow">
          <input readOnly value={publicUrl} aria-label="Ссылка на КП" />
          <button type="button" className="sm" onClick={copyLink}>
            Копировать
          </button>
        </div>
        <p className="muted" style={{ margin: '8px 0 0' }}>
          Открывается без входа в кабинет у любого, у кого есть ссылка и доступ: пароль или email из списка.
        </p>
        <div className="acts">
          <Link href={`/p/${v.publication.token}`}>Открыть как клиент</Link>
          <button type="button" className="danger" disabled={busy} onClick={revokeCurrent}>
            Отозвать ссылку
          </button>
        </div>
      </section>
    ) : v.kind !== 'final' ? (
      <section className="card">
        <h2>Ссылка для клиента</h2>
        <p className="muted">Ссылку получают на итоговое КП: сначала «Зафиксировать».</p>
      </section>
    ) : (
      <section className="card">
        <h2>Ссылка для клиента</h2>
        <p className="muted">Страница без входа в кабинет: документ и кнопки «Согласовать» и «Заказать». Вы увидите просмотры и нажатия в аналитике.</p>
        <div className="seg" role="group" aria-label="Способ входа">
          <button type="button" className={pubMode === 'password' ? 'on' : ''} onClick={() => setPubMode('password')}>
            По паролю
          </button>
          <button type="button" className={pubMode === 'email' ? 'on' : ''} onClick={() => setPubMode('email')}>
            По email
          </button>
        </div>
        {pubMode === 'password' ? (
          <label className="field">
            Пароль (сообщите клиенту отдельно)
            <input ref={passwordRef} type="text" autoComplete="new-password" placeholder="от 4 символов" />
          </label>
        ) : (
          <label className="field">
            Адреса клиентов — через запятую
            <textarea ref={emailsRef} rows={3} placeholder="zakup@example.ru, dir@example.ru" />
          </label>
        )}
        <label className="field">
          Срок действия ссылки
          <select value={pubDays ?? ''} onChange={(e) => setPubDays(e.target.value === '' ? null : Number(e.target.value))}>
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
            <option value={90}>90 дней</option>
            <option value="">Без ограничения</option>
          </select>
        </label>
        <div className="acts">
          <button type="button" className="primary" disabled={busy} onClick={publish}>
            Опубликовать
          </button>
        </div>
      </section>
    );

  const drawer = field ? (
    <KpDialog className="kp-editor" labelledBy="kpEdlgTitle" onDismiss={closeEditor}>
      <div className="inner">
        <div className="ehead">
          <h2 id="kpEdlgTitle">{fieldLabel(field)}</h2>
          <span className="st st-final" hidden={!field.overridden}>
            изменено
          </span>
        </div>
        <div className="ebody">
          {field.type === 'rich' ? (
            <RichField
              key={field.key}
              ref={richRef}
              doc={field.value ?? field.source}
              label={field.label}
              onChange={(doc) => patchSoon({ [field.key]: doc })}
            />
          ) : field.type === 'text' ? (
            <>
              <label className="field">
                Текст
                <input
                  ref={textRef}
                  type="text"
                  maxLength={500}
                  defaultValue={field.value ?? sourceText(field)}
                  onChange={(e) => patchSoon({ [field.key]: e.target.value.trim() || null })}
                />
              </label>
              <p className="muted small">
                {field.overridden
                  ? `Сейчас изменено. Первоначально: ${sourceText(field) || 'текст из источника'}`
                  : 'Сейчас — из источника. Измените, и здесь появится возможность сброса.'}
              </p>
            </>
          ) : (
            <>
              <div className="thumbs">
                {(field.images ?? []).map((img) => (
                  <button
                    type="button"
                    key={img.ref}
                    className={'thumb' + (field.value === img.ref ? ' on' : '')}
                    onClick={() => pickImage(img.ref)}
                    aria-label={img.alt || 'Картинка'}
                    title={img.alt || 'Картинка'}
                  >
                    <img src={img.dataUrl} alt="" />
                  </button>
                ))}
              </div>
              {(field.images ?? []).length ? null : <p className="muted">Вариантов нет — загрузите свою картинку.</p>}
              <label className="upl">
                Загрузить свою
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    uploadImage(file);
                  }}
                />
              </label>
              <p className="muted small" style={{ margin: 0 }}>
                PNG или JPEG до 1 МБ; большое уменьшится до 1600 px по большей стороне.
              </p>
            </>
          )}
        </div>
        <div className="efoot">
          <button type="button" className="danger sm" disabled={!field.overridden} onClick={resetField}>
            {resetLabel(field)}
          </button>
          <button type="button" className="primary sm" onClick={closeEditor}>
            Готово
          </button>
        </div>
      </div>
    </KpDialog>
  ) : null;

  return (
    <>
      {head(v.number || 'Черновик КП', `${v.number ? 'Итоговое предложение' : 'Редактируемый черновик'} · от ${v.seller.brand} · изменено ${v.updatedAtLabel}`)}
      <KpPage>
        <style dangerouslySetInnerHTML={{ __html: v.doc.css }} />
        <main className="band">
          <div className="wrap">
            <div className="workbar">
              <div className="meta">
                <StatusBadge status={v.status} label={v.statusLabel} />
                <span className={saveState === 'Не сохранено' ? 'errtext small' : 'muted small'}>
                  {editable ? saveState || 'Все правки сохраняются сами' : 'Только чтение'}
                </span>
              </div>
              <div className="acts">
                {Object.keys(FORMAT_LABEL).map((f) => (
                  <button type="button" key={f} onClick={() => exportFile(f)}>
                    {FORMAT_LABEL[f]}
                  </button>
                ))}
              </div>
            </div>
            <div className="work">
              <div className="paper" ref={paperRef} onClick={onPaperClick} dangerouslySetInnerHTML={{ __html: v.doc.html }} />
              <aside className="side">
                <section className="card">
                  <h2>Состояние</h2>
                  {editable ? (
                    <>
                      <p className="muted">
                        Черновик можно менять. «Зафиксировать» превращает его в итог с номером: итог не редактируется, изменения — через
                        копию в черновик.
                      </p>
                      <div className="acts">
                        <button type="button" className="primary" disabled={busy} onClick={finalize}>
                          Зафиксировать
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="muted">
                        Итог № {v.number} от {v.createdAtLabel}. Текст, цены и картинки не меняются — так документ ушёл или уйдёт
                        клиенту.
                      </p>
                      <div className="acts">
                        <button type="button" disabled={busy} onClick={copy}>
                          Скопировать в черновик
                        </button>
                      </div>
                    </>
                  )}
                </section>
                <section className="card">
                  <h2>Шаблон</h2>
                  <div className="tplt">
                    {v.templates.map((tp) => (
                      <label key={tp.id}>
                        <input
                          type="radio"
                          name="kp-template"
                          value={tp.id}
                          checked={tp.id === t.templateId}
                          disabled={!editable}
                          onChange={() => saveSettingsPatch({ templateId: tp.id })}
                        />
                        <span>
                          <b>{tp.name}</b>
                          <span>{tp.description}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </section>
                <SettingsCard key={`${v.proposalId}:${v.versionId}`} view={v} saveSoon={settingsSoon} titleRef={titleRef} personRef={personRef} />
                {publicationCard}
                <section className="card">
                  <h2>Аналитика просмотров</h2>
                  {analytics ? <AnalyticsBlock analytics={analytics} kind={v.kind} /> : <p className="muted">—</p>}
                </section>
                <section className="card">
                  <h2>История версий</h2>
                  {history ? <HistoryBlock history={history} /> : <p className="muted">—</p>}
                </section>
              </aside>
            </div>
          </div>
        </main>
        {drawer}
        {dialog}
      </KpPage>
    </>
  );
}

export default function ProposalPage() {
  return (
    <KpUiProvider>
      <Editor />
    </KpUiProvider>
  );
}
