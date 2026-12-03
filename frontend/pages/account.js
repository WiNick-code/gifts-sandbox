import { useState, useEffect, useCallback } from 'react';
import Header from '../components/Header';
import { useCustomer } from '../context/CustomerContext';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Личный кабинет клиента.
//
// ① Проверка макета: клиент выбирает тип нанесения (полный каталог техтребований gifts.ru),
//    загружает PDF — модуль layout/ на бэкене разбирает файл и перечисляет несоответствия
//    по пунктам ТТ. Без визуализации на превью (следующий этап) — списком, по пунктам.
// ② Мои макеты: прошедшие проверку макеты сохраняются в кабинете (с подтверждением)
//    и используются в корзине. Сохранённый макет неизменяем — допускается только удаление.
// ③ Мои заказы: оформленные заказы и черновики; метка «требуется доработка макета»
//    с раскрывающимся списком несоответствий из отчёта, сохранённого вместе с заказом.

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '');

const severityLabel = { error: 'несоответствие', warning: 'оценка', manual: 'проверит технолог' };

function IssueList({ issues, openByDefault = false }) {
  if (!issues?.length) return null;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const manual = issues.filter((i) => i.severity === 'manual');
  return (
    <details open={openByDefault} className="mt-2 text-xs border border-gray-200 rounded-lg bg-gray-50">
      <summary className="cursor-pointer px-3 py-1.5 text-gray-600 select-none">
        {errors.length > 0 && <span className="text-red-600 font-medium">{errors.length} несоответствий</span>}
        {errors.length > 0 && warnings.length > 0 && ' · '}
        {warnings.length > 0 && <span className="text-yellow-700">{warnings.length} оценок</span>}
        {manual.length > 0 && <span className="text-gray-500"> · {manual.length} пунктов проверит технолог</span>}
      </summary>
      <ul className="px-3 pb-2 pt-1 space-y-1.5">
        {errors.map((i, idx) => (
          <li key={'e' + idx} className="text-red-700">
            ⚠️ {i.message}
            {i.expected && <span className="text-gray-600"> (требование: {i.expected}{i.actual ? `, в макете: ${i.actual}` : ''})</span>}
          </li>
        ))}
        {warnings.map((i, idx) => (
          <li key={'w' + idx} className="text-yellow-800">💡 {i.message}</li>
        ))}
        {manual.map((i, idx) => (
          <li key={'m' + idx} className="text-gray-500">🔍 {i.message}</li>
        ))}
      </ul>
    </details>
  );
}

// ① Проверка макета: селектор технологии + загрузка PDF → пункты ТТ.
function LayoutChecker({ customerId, onSaved }) {
  const [specs, setSpecs] = useState({ technologies: [], common: null });
  const [techId, setTechId] = useState('');
  const [result, setResult] = useState(null); // { layoutId, fileName, report }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmSave, setConfirmSave] = useState(null); // { layoutId, fileName, techName }

  useEffect(() => {
    fetch(API + '/api/layout/specs')
      .then((res) => res.json())
      .then((data) => {
        setSpecs({ technologies: data.technologies || [], common: data.common || null });
        if ((data.technologies || []).length) setTechId((cur) => cur || data.technologies[0].id);
      })
      .catch(() => setError('Не удалось загрузить каталог техтребований'));
  }, []);

  const groups = {};
  for (const t of specs.technologies) {
    (groups[t.group] = groups[t.group] || []).push(t);
  }

  const handleFile = async (file) => {
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setError('Файл больше 25 МБ');
      return;
    }
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const pdfBase64 = await fileToBase64(file);
      const res = await fetch(API + '/api/layout/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64, fileName: file.name, techId, customerId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      setResult(data);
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
      const res = await fetch(API + '/api/layout/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, layoutId: target.layoutId, techId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };

  const report = result?.report;

  return (
    <section className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900">Проверка макета нанесения</h2>
      <p className="text-sm text-gray-600 mt-1">
        Загрузите PDF — сверим с техническими требованиями gifts.ru по выбранному типу нанесения
        и покажем несоответствия по пунктам.
      </p>

      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Тип нанесения</label>
          <select
            value={techId}
            onChange={(e) => { setTechId(e.target.value); setResult(null); }}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-primary"
          >
            {Object.entries(groups).map(([group, list]) => (
              <optgroup key={group} label={group}>
                {list.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.codes})</option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <label className={'w-full py-2.5 rounded-lg font-medium text-center cursor-pointer transition-colors ' +
            (busy ? 'bg-gray-200 text-gray-400' : 'bg-primary text-white hover:bg-[var(--palette-primary-hover)]')}>
            {busy ? 'Проверяем макет…' : 'Загрузить PDF-макет'}
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              disabled={busy || !techId}
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
          </label>
        </div>
      </div>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {report && (
        <div className={'mt-4 p-4 rounded-xl border ' + (report.ok ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50')}>
          <p className="font-medium text-gray-900">
            {report.ok ? '✅ Макет соответствует требованиям «' : '⚠️ Есть несоответствия требованиям «'}{report.techName}»
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            {result.fileName} · проверено {fmtDate(report.checkedAt)}
          </p>
          <IssueList issues={report.issues} openByDefault />
          {report.ok && customerId && (
            <button
              onClick={() => setConfirmSave({ layoutId: result.layoutId, fileName: result.fileName, techName: report.techName })}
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
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl">
            <h3 className="text-lg font-bold text-gray-900">Сохранить макет в кабинет?</h3>
            <p className="text-sm text-gray-600 mt-2">
              «{confirmSave.fileName}» сохранится как проверенный для «{confirmSave.techName}».
              Изменить сохранённый макет нельзя — допускается только удаление. Обновлённый файл
              сохраняется как новый макет.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => setConfirmSave(null)}
                className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-700 font-medium"
              >
                Отмена
              </button>
              <button
                onClick={doSave}
                className="flex-1 py-2 rounded-lg bg-primary text-white font-medium hover:bg-[var(--palette-primary-hover)]"
              >
                Сохранить
              </button>
            </div>
          </div>
        </div>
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
      const res = await fetch(
        `${API}/api/layout/library?customerId=${encodeURIComponent(customerId)}&layoutId=${encodeURIComponent(target.layoutId)}&techId=${encodeURIComponent(target.techId)}`,
        { method: 'DELETE' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      refresh();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <section className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900">Мои макеты</h2>
      <p className="text-sm text-gray-600 mt-1">
        Проверенные макеты для повторного использования в корзине. Сохранённый макет
        изменить нельзя — только удалить.
      </p>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {items.length === 0 ? (
        <p className="text-sm text-gray-500 mt-4">
          Пока пусто. Проверьте макет выше и сохраните его — он будет ждать вас при оформлении заказа.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-gray-100">
          {items.map((l) => (
            <li key={l.layoutId + l.techId} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-900 truncate">{l.fileName}</p>
                <p className="text-xs text-gray-500">
                  {l.techName} · сохранён {fmtDate(l.savedAt)}
                  {l.ok === true && <span className="text-green-700"> · проверку прошёл</span>}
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
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl">
            <h3 className="text-lg font-bold text-gray-900">Удалить макет из кабинета?</h3>
            <p className="text-sm text-gray-600 mt-2">
              «{confirmDelete.fileName}» ({confirmDelete.techName}) пропадёт из списка.
              Уже оформленные заказы сохранят свои копии и отчёты проверки.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => setConfirmDelete(null)}
                className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-700 font-medium"
              >
                Отмена
              </button>
              <button
                onClick={doDelete}
                className="flex-1 py-2 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700"
              >
                Удалить
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ③ Мои заказы: оформленные заказы и черновики; отчёты проверки сохранены вместе с заказом.
function OrderList({ customerId }) {
  const [orders, setOrders] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    if (!customerId) { setOrders([]); setLoaded(true); return; }
    fetch(`${API}/api/orders?customerId=${encodeURIComponent(customerId)}`)
      .then((res) => res.json())
      .then((list) => setOrders(Array.isArray(list) ? list : []))
      .catch(() => setOrders([]))
      .finally(() => setLoaded(true));
  }, [customerId]);

  useEffect(refresh, [refresh]);

  if (!loaded) return <section className="text-sm text-gray-500">Загружаем заказы…</section>;

  return (
    <section className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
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
                <span className={'text-xs px-2 py-0.5 rounded-full font-semibold ' +
                  (o.status === 'draft' ? 'bg-gray-100 text-gray-700' : 'bg-green-50 text-green-700')}>
                  {o.status === 'draft' ? 'черновик' : 'заказ'}
                </span>
                {o.status !== 'draft' && o.needsLayoutRevision && (
                  <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                    ⚠️ Требуется доработка макета
                  </span>
                )}
                <span className="text-xs text-gray-500 ml-auto">{fmtDate(o.fixedAt)}</span>
              </div>
              <p className="text-sm text-gray-700 mt-1">
                Итого: <span className="font-medium">{Number(o.total || 0).toLocaleString('ru-RU')} ₽</span>
              </p>
              {o.lines?.length > 0 && (
                <ul className="mt-2 space-y-2">
                  {o.lines.filter((l) => l.imprint).map((l, idx) => (
                    <li key={idx} className="text-xs text-gray-600">
                      <span className="font-medium text-gray-800">{l.name}</span> — {l.imprint.techName}
                      {' '}· макет: {l.imprint.fileName}
                      {!l.imprint.report?.ok && (
                        <IssueList issues={l.imprint.report?.issues || []} openByDefault={o.status === 'draft'} />
                      )}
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

export default function AccountPage() {
  const { customerId, customers } = useCustomer();
  const [library, setLibrary] = useState([]);

  const refreshLibrary = useCallback(() => {
    if (!customerId) { setLibrary([]); return; }
    fetch(`${API}/api/layout/library?customerId=${encodeURIComponent(customerId)}`)
      .then((res) => res.json())
      .then((list) => setLibrary(Array.isArray(list) ? list : []))
      .catch(() => setLibrary([]));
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
            Выберите клиента в шапке — кабинет показывает его макеты и заказы.
          </p>
        )}

        <LayoutChecker customerId={customerId} onSaved={refreshLibrary} />
        <SavedLayouts customerId={customerId} items={library} refresh={refreshLibrary} />
        <OrderList customerId={customerId} />
      </main>
    </div>
  );
}
