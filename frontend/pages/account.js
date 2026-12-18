import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import Header from '../components/Header';
import IssueList from '../components/IssueList';
import { useCustomer } from '../context/CustomerContext';
import { api, fetchLibrary, layoutFileUrl } from '../lib/api';

const MAX_PDF = 25 * 1024 * 1024;

// Личный кабинет клиента.
//
// ① Проверка макета: клиент выбирает технологию нанесения (активные пресеты внешнего
//    модуля проверки макетов — каталог gifts.ru и созданные в админке), загружает PDF —
//    модуль разбирает файл и перечисляет несоответствия по пунктам требований.
// ② Мои макеты: прошедшие проверку макеты сохраняются в кабинете (с подтверждением)
//    и используются в корзине. Сохранённый макет неизменяем — допускается только удаление.
// ③ Корзины без макета: корзины, где макеты не прошли проверку и клиент решил сохранить
//    корзину без макета, — к ним можно вернуться, исправить макет и проверить его снова.
// ④ Мои заказы: заказы с макетами и отчётами на момент оформления; метка «требуется
//    доработка макета» — у оформленных с согласием на доработку.
// ⑤ Мои КП: вход в коммерческие предложения покупателя (страницы /proposals).

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });

// Дата фиксации цен в заказе — день (YYYY-MM-DD): время у неё показывать нечего
const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? d.toLocaleDateString('ru-RU', { dateStyle: 'short' })
    : d.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
};

// Значки-отметки (вместо пиктограмм-эмодзи): успех и предупреждение.
function Mark({ kind }) {
  const ok = kind === 'ok';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className={'inline-block w-4 h-4 mr-1 -mt-0.5 ' + (ok ? 'text-green-600' : 'text-orange-600')}
      aria-hidden="true"
    >
      {ok ? (
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
      ) : (
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      )}
    </svg>
  );
}

function ConfirmDialog({ title, text, confirmLabel, onConfirm, onCancel, danger }) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true">
      <div className="bg-panel rounded-2xl max-w-md w-full p-6 shadow-xl">
        <h3 className="text-lg font-bold text-gray-900">{title}</h3>
        <p className="text-sm text-gray-600 mt-2">{text}</p>
        <div className="mt-5 flex gap-3">
          <button
            onClick={onCancel}
            className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-700 font-medium"
          >
            Отмена
          </button>
          <button
            onClick={onConfirm}
            className={'flex-1 py-2 rounded-lg text-on-accent font-medium ' + (danger ? 'bg-red-600 hover:bg-red-700' : 'bg-primary hover:bg-[var(--palette-primary-hover)]')}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ① Проверка макета: селектор технологии + загрузка PDF → пункты требований.
function LayoutChecker({ customerId, onSaved }) {
  const [presets, setPresets] = useState([]);
  const [presetId, setPresetId] = useState('');
  const [result, setResult] = useState(null); // { layoutId, fileName, report }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmSave, setConfirmSave] = useState(null); // { layoutId, fileName, presetName }

  useEffect(() => {
    let alive = true;
    api('/api/layout/presets')
      .then((data) => {
        if (!alive) return;
        const list = Array.isArray(data.presets) ? data.presets : [];
        setPresets(list);
        setPresetId((cur) => cur || (list[0]?.id ?? ''));
      })
      .catch((e) => { if (alive) setError('Не удалось загрузить каталог технологий: ' + e.message); });
    return () => { alive = false; };
  }, []);

  const groups = [];
  for (const p of presets) {
    let g = groups.find(([name]) => name === p.preset.group);
    if (!g) groups.push((g = [p.preset.group, []]));
    g[1].push(p);
  }

  const handleFile = async (file) => {
    if (!file) return;
    if (file.size > MAX_PDF) {
      setError('Файл больше 25 МБ');
      return;
    }
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const data = await api('/api/layout/check', {
        method: 'POST',
        body: { pdfBase64: await fileToBase64(file), fileName: file.name, presetId, customerId },
      });
      // имя файла — каким его загрузил клиент: тот же файл мог уже лежать в модуле под другим именем
      setResult({ ...data, fileName: file.name });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Сохранение в кабинет — только прошедший проверку макет и только после подтверждения.
  const doSave = async () => {
    const target = confirmSave;
    setConfirmSave(null);
    if (!target) return;
    try {
      await api('/api/layout/library', { method: 'POST', body: { customerId, layoutId: target.layoutId, presetId, fileName: target.fileName } });
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };

  const report = result?.report;

  return (
    <section className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900">Проверка макета нанесения</h2>
      <p className="text-sm text-gray-600 mt-1">
        Загрузите PDF — внешний модуль проверки сверит его с техническими требованиями gifts.ru
        по выбранной технологии и покажет несоответствия по пунктам.
      </p>

      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="checker-preset">Технология нанесения</label>
          <select
            id="checker-preset"
            value={presetId}
            onChange={(e) => { setPresetId(e.target.value); setResult(null); }}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-panel focus:ring-2 focus:ring-primary"
          >
            {groups.map(([group, list]) => (
              <optgroup key={group} label={group}>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>{p.preset.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <label
            className={'w-full py-2.5 rounded-lg font-medium text-center cursor-pointer transition-colors ' +
              (busy ? 'bg-gray-200 text-gray-400' : 'bg-primary text-on-accent hover:bg-[var(--palette-primary-hover)]')}
          >
            {busy ? 'Проверяем макет…' : 'Загрузить PDF-макет'}
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              disabled={busy || !presetId}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                handleFile(file);
              }}
            />
          </label>
        </div>
      </div>

      {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}

      {report && (
        <div className={'mt-4 p-4 rounded-xl border ' + (report.ok ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50')}>
          <p className="font-medium text-gray-900">
            <Mark kind={report.ok ? 'ok' : 'warn'} />
            {report.ok ? 'Макет соответствует требованиям «' : 'Есть несоответствия требованиям «'}{report.presetName}»
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            {result.fileName} · проверено {fmtDate(report.checkedAt)}
          </p>
          <IssueList issues={report.issues} openByDefault />
          {report.ok && customerId && (
            <button
              onClick={() => setConfirmSave({ layoutId: result.layoutId, fileName: result.fileName, presetName: report.presetName })}
              className="mt-3 px-4 py-2 rounded-lg text-sm font-medium border border-gray-300 text-gray-800 hover:border-primary hover:text-primary"
            >
              Сохранить в кабинет
            </button>
          )}
          {report.ok && !customerId && (
            <p className="mt-2 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              Выберите клиента в шапке, чтобы сохранить макет в кабинет.
            </p>
          )}
        </div>
      )}

      {/* Подтверждение сохранения: макет станет неизменяемым — только удаление */}
      {confirmSave && (
        <ConfirmDialog
          title="Сохранить макет в кабинет?"
          text={`«${confirmSave.fileName}» сохранится как проверенный для «${confirmSave.presetName}». Изменить сохранённый макет нельзя — допускается только удаление. Обновлённый файл сохраняется как новый макет.`}
          confirmLabel="Сохранить"
          onConfirm={doSave}
          onCancel={() => setConfirmSave(null)}
        />
      )}
    </section>
  );
}

// ② Мои макеты: библиотека кабинета. Неизменяемые объекты — только удаление.
function SavedLayouts({ customerId, items, refresh }) {
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [error, setError] = useState(null);

  const doDelete = async () => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    try {
      await api('/api/layout/library?customerId=' + encodeURIComponent(customerId) +
        '&layoutId=' + encodeURIComponent(target.layoutId) + '&presetId=' + encodeURIComponent(target.presetId), { method: 'DELETE' });
      refresh();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <section className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900">Мои макеты</h2>
      <p className="text-sm text-gray-600 mt-1">
        Проверенные макеты для повторного использования в корзине. Сохранённый макет
        изменить нельзя — только удалить.
      </p>

      {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}

      {items.length === 0 ? (
        <p className="text-sm text-gray-500 mt-4">
          Пока пусто. Проверьте макет выше и сохраните его — он будет ждать вас при оформлении заказа.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-gray-100">
          {items.map((l) => (
            <li key={l.layoutId + l.presetId} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-900 truncate">{l.fileName}</p>
                <p className="text-xs text-gray-500">
                  {l.presetName} · сохранён {fmtDate(l.savedAt)}
                  <span className="text-green-700"> · проверку прошёл</span>
                </p>
              </div>
              <button
                onClick={() => setConfirmDelete(l)}
                className="text-xs text-red-600 hover:underline flex-shrink-0"
              >
                Удалить
              </button>
            </li>
          ))}
        </ul>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Удалить макет из кабинета?"
          text={`«${confirmDelete.fileName}» (${confirmDelete.presetName}) пропадёт из списка. Уже оформленные заказы сохранят свои макеты и отчёты проверки.`}
          confirmLabel="Удалить"
          danger
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </section>
  );
}

// ③ Корзины без макета: сохранены решением «Сохранить корзину без макета».
function SavedCarts({ customerId }) {
  const [carts, setCarts] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(() => {
    if (!customerId) { setCarts([]); setLoaded(true); return; }
    let alive = true;
    api('/api/carts/saved?customerId=' + encodeURIComponent(customerId))
      .then((list) => { if (alive) setCarts(Array.isArray(list) ? list : []); })
      .catch(() => { if (alive) setCarts([]); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [customerId]);

  useEffect(refresh, [refresh]);

  const doDelete = async () => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    try {
      await api('/api/carts/saved/' + encodeURIComponent(target.id) + '?customerId=' + encodeURIComponent(customerId), { method: 'DELETE' });
      refresh();
    } catch (e) {
      setError(e.message);
    }
  };

  if (!loaded) return <section className="text-sm text-gray-500">Загружаем корзины…</section>;
  if (!carts.length && !error) return null;

  return (
    <section className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900">Корзины без макета</h2>
      <p className="text-sm text-gray-600 mt-1">
        Макеты в этих корзинах не прошли проверку, и вы решили сохранить корзину без макета.
        Вернитесь в корзину, исправьте макет — проверка запустится заново.
      </p>
      {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
      <ul className="mt-4 space-y-3">
        {carts.map((c) => (
          <li key={c.id} className="border border-gray-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-900">
                <span className="font-mono">{c.id}</span>
                <span className="ml-2 text-xs px-2 py-0.5 rounded-full font-semibold bg-gray-100 text-gray-700">
                  без макета
                </span>
              </p>
              <p className="text-xs text-gray-500 mt-0.5">
                Сохранена {fmtDate(c.savedAt)} · позиций: {c.lines?.length ?? 0}
                {c.iteration > 1 && ` · проверка макетов: попытка ${c.iteration}`}
              </p>
            </div>
            <Link
              href={'/cart?resume=' + encodeURIComponent(c.id)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-primary text-on-accent hover:bg-[var(--palette-primary-hover)]"
            >
              Продолжить в корзине
            </Link>
            <button onClick={() => setConfirmDelete(c)} className="text-xs text-red-600 hover:underline">
              Удалить
            </button>
          </li>
        ))}
      </ul>

      {confirmDelete && (
        <ConfirmDialog
          title="Удалить сохранённую корзину?"
          text={`Корзина ${confirmDelete.id} (${confirmDelete.lines?.length ?? 0} позиций) будет удалена без возможности вернуться к ней.`}
          confirmLabel="Удалить"
          danger
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </section>
  );
}

// ④ Мои заказы: макеты и отчёты проверки сохранены вместе с заказом.
const ORDER_STATUS = { launched: 'запущен', awaiting_prepayment: 'ожидает предоплаты' };

function OrderList({ customerId }) {
  const [orders, setOrders] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    if (!customerId) { setOrders([]); setLoaded(true); return; }
    let alive = true;
    api('/api/orders?customerId=' + encodeURIComponent(customerId))
      .then((list) => { if (alive) setOrders(Array.isArray(list) ? list : []); })
      .catch(() => { if (alive) setOrders([]); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [customerId]);

  useEffect(refresh, [refresh]);

  if (!loaded) return <section className="text-sm text-gray-500">Загружаем заказы…</section>;

  return (
    <section className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Мои заказы</h2>
        <button onClick={refresh} className="text-xs text-gray-500 hover:text-primary underline">обновить</button>
      </div>

      {orders.length === 0 ? (
        <p className="text-sm text-gray-500 mt-4">Заказов пока нет.</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {orders.map((o) => (
            <li key={o.id} className="border border-gray-200 rounded-xl p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm text-gray-900">{o.id}</span>
                <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-green-50 text-green-700">
                  {ORDER_STATUS[o.status] ?? 'заказ'}
                </span>
                {o.needsLayoutRevision && (
                  <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                    <Mark kind="warn" />Требуется доработка макета
                  </span>
                )}
                <span className="text-xs text-gray-500 ml-auto">{fmtDate(o.fixedAt)}</span>
              </div>
              <p className="text-sm text-gray-700 mt-1">
                Итого: <span className="font-medium">{Number(o.total || 0).toLocaleString('ru-RU')} ₽</span>
              </p>
              {o.revisionAgreement && (
                <p className="text-xs text-gray-500 mt-0.5">
                  Оформлен с согласием на условия доработки макета (версия {o.revisionAgreement.termsVersion},
                  {fmtDate(o.revisionAgreement.agreedAt)}): дизайнеры поставщика исправят макеты.
                </p>
              )}
              {o.lines?.length > 0 && o.lines.some((l) => l.imprint) && (
                <ul className="mt-2 space-y-2">
                  {o.lines.filter((l) => l.imprint).map((l, idx) => (
                    <li key={idx} className="text-xs text-gray-600">
                      {/* заказы прежнего хранилища (до модуля) жили без пресета; их файлы модуль не отдаёт */}
                      <span className="font-medium text-gray-800">{l.name}</span>
                      {l.imprint.presetName && <> — {l.imprint.presetName}</>}
                      {' '}· макет: {l.imprint.fileName}{' '}
                      {l.imprint.presetId && (
                        <a href={layoutFileUrl(l.imprint.layoutId)} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                          открыть PDF
                        </a>
                      )}
                      {l.imprint.report?.ok === false && <IssueList issues={l.imprint.report?.issues || []} />}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ⑤ Мои КП: коммерческие предложения покупателя — черновики, итоги, ссылки для клиентов
//    и аналитика просмотров. Здесь только вход: раздел живёт на своих страницах (/proposals).

function ProposalsEntry() {
  return (
    <section className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200 flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Мои КП</h2>
        <p className="text-sm text-gray-600 mt-1">Черновики и итоговые предложения: правки, ссылка для клиента, аналитика просмотров.</p>
      </div>
      <Link
        href="/proposals"
        className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 font-medium hover:border-gray-500 transition-colors"
      >
        Открыть
      </Link>
    </section>
  );
}

export default function AccountPage() {
  const { customerId, customers } = useCustomer();
  const [library, setLibrary] = useState([]);

  const refreshLibrary = useCallback(() => {
    if (!customerId) { setLibrary([]); return; }
    let alive = true;
    fetchLibrary(customerId)
      .then((list) => { if (alive) setLibrary(list); })
      .catch(() => { if (alive) setLibrary([]); });
    return () => { alive = false; };
  }, [customerId]);

  useEffect(refreshLibrary, [refreshLibrary]);

  const customerName = customers.find((c) => c.id === customerId)?.name;

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title="Личный кабинет"
        subtitle={customerName || undefined}
        backHref="/"
        backLabel="← В каталог"
      />

      <main className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        {!customerId && (
          <p className="text-sm text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3">
            Выберите клиента в шапке — кабинет показывает его макеты, корзины и заказы.
          </p>
        )}

        <LayoutChecker customerId={customerId} onSaved={refreshLibrary} />
        <SavedLayouts customerId={customerId} items={library} refresh={refreshLibrary} />
        <SavedCarts customerId={customerId} />
        <OrderList customerId={customerId} />
        <ProposalsEntry />
      </main>
    </div>
  );
}
