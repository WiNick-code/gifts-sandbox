import Link from 'next/link';
import { useState, useEffect, useCallback } from 'react';
import Header from '../components/Header';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CALC = process.env.NEXT_PUBLIC_CALCULATOR_URL || 'http://localhost:8000';

// Проверка макета по техтребованиям — в корзине, при выборе типа нанесения.
// Факты о PDF достаёт модуль layout/ на бэкенде: шрифты в кривых, цветовая модель,
// dpi, толщины линий, прозрачность... Несоответствия — по пунктам ТТ (gifts.ru).
// При запуске заказа с несоответствиями клиент выбирает: «Исправить макет»
// (заказ не оформляется, корзина уходит в черновики кабинета) или
// «Отправить на доработку» (заказ оформляется с меткой «требуется доработка макета»).

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });

// Пункты проверки: error — несоответствие, warning — оценка, manual — проверит технолог.
function IssueList({ issues, openByDefault = false }) {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const manual = issues.filter((i) => i.severity === 'manual');
  if (!issues.length) return null;
  return (
    <details open={openByDefault} className="mt-1 text-xs border border-gray-200 rounded-lg bg-gray-50">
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
          <li key={'w' + idx} className="text-yellow-800">
            💡 {i.message}
            {i.expected && <span className="text-gray-600"> (требование: {i.expected}{i.actual ? `, в макете: ${i.actual}` : ''})</span>}
          </li>
        ))}
        {manual.map((i, idx) => (
          <li key={'m' + idx} className="text-gray-500">🔍 {i.message}</li>
        ))}
      </ul>
    </details>
  );
}

function LineCard({ item, pricedLine, methodSpecs, library, customerId, onUpdate, onRemove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showLibrary, setShowLibrary] = useState(false);

  const spec = methodSpecs.find((s) => s.prototypeMethod === item.print_method_code);

  // Смена типа нанесения: пересчитываем цену нанесения (калькулятор) и перепроверяем
  // прикреплённый макет — требования у технологий разные.
  const changeMethod = async (code) => {
    const nextSpec = methodSpecs.find((s) => s.prototypeMethod === code);
    setError(null);
    setBusy(true);
    try {
      const patch = { print_method_code: code, print_method_name: nextSpec ? nextSpec.name : code };
      // цена нанесения — калькулятор
      try {
        const res = await fetch(CALC + '/api/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            product_id: item.product_id,
            print_method: code,
            quantity: item.quantity,
            colors: Number(item.colors) || 1,
          }),
        });
        if (res.ok) {
          const calc = await res.json();
          patch.print_price_per_unit = calc.price_per_unit;
          patch.setup_fee = calc.setup_fee;
          patch.print_total = Number(calc.total_price) || 0;
          patch.production_days = calc.production_days;
        }
      } catch { /* калькулятор недоступен — цену обновит повторное добавление из карточки */ }
      // перепроверка макета по новой технологии
      if (item.layout && nextSpec) {
        const res = await fetch(`${API}/api/layout/${item.layout.layoutId}/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ techId: nextSpec.id }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
        patch.layout = { ...item.layout, techId: nextSpec.id, check: { ok: data.report.ok, issues: data.report.issues } };
      }
      onUpdate(item.cartItemId, patch);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const checkAndAttach = async (layout) => {
    if (!spec) return;
    const res = await fetch(`${API}/api/layout/${layout.layoutId}/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ techId: spec.id }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
    onUpdate(item.cartItemId, {
      layout: { ...layout, techId: spec.id, check: { ok: data.report.ok, issues: data.report.issues } },
    });
  };

  // Загрузка PDF: объект уходит в хранилище Git-метода, затем проверка по технологии строки.
  const uploadLayout = async (file) => {
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setError('Файл больше 25 МБ');
      return;
    }
    setError(null);
    setBusy(true);
    setShowLibrary(false);
    try {
      const pdfBase64 = await fileToBase64(file);
      const res = await fetch(API + '/api/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64, fileName: file.name, customerId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      await checkAndAttach({ layoutId: data.layoutId, fileName: data.fileName, source: 'upload' });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const pickFromLibrary = async (entry) => {
    setShowLibrary(false);
    if (!entry) return;
    setError(null);
    setBusy(true);
    try {
      await checkAndAttach({ layoutId: entry.layoutId, fileName: entry.fileName, source: 'library' });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const removeLayout = () => onUpdate(item.cartItemId, { layout: null });

  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
  const applied = pricedLine?.applied;
  const check = item.layout?.check;

  return (
    <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200 flex flex-col sm:flex-row gap-6">
      <div className="w-full sm:w-32 h-32 bg-gray-100 rounded-lg flex items-center justify-center flex-shrink-0">
        <span className="text-gray-400 text-4xl">📷</span>
      </div>

      <div className="flex-1">
        <Link href={'/product/' + item.product_id} className="text-lg font-bold text-gray-900 hover:text-primary">
          {item.product_name}
        </Link>

        {/* Тип нанесения выбирается прямо в корзине — макет проверяется по его ТТ */}
        <label className="block text-sm text-gray-600 mt-2">
          Нанесение:
          <select
            value={item.print_method_code}
            onChange={(e) => changeMethod(e.target.value)}
            disabled={busy}
            className="ml-2 px-2 py-1 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-primary"
          >
            {methodSpecs.map((s) => (
              <option key={s.id} value={s.prototypeMethod}>{s.name}</option>
            ))}
          </select>
        </label>

        <p className="text-sm text-gray-600 mt-1">
          Тираж: <span className="font-medium">{item.quantity} шт.</span>
          {' '}· Цветов: <span className="font-medium">{item.colors}</span>
          {' '}· Срок: <span className="font-medium">{item.production_days} раб. дней</span>
        </p>

        {/* Цена товара — движок: применённое условие и объяснение */}
        {pricedLine && (
          <div className="mt-2 text-xs text-gray-600 space-y-1">
            <div>
              Товары: <span className="font-medium">{fmt(pricedLine.total)} ₽</span>
              {' '}({fmt(pricedLine.unitPrice)} ₽/шт.
              {pricedLine.unitPrice < pricedLine.listPrice && (
                <span className="text-green-700"> — по прайсу {fmt(pricedLine.listPrice)} ₽</span>
              )})
            </div>
            {applied && applied.source !== 'list' && (
              <div>
                <span className={'inline-block px-2 py-0.5 rounded-full text-xs font-semibold ' +
                  (applied.source === 'promo'
                    ? 'bg-[var(--palette-badge-promo-bg)] text-[var(--palette-badge-promo-text)]'
                    : 'bg-blue-100 text-blue-700')}>
                  {applied.source === 'promo' ? 'Акция' : 'Договор'}
                </span>{' '}
                {applied.title}
              </div>
            )}
            {pricedLine.candidates
              .filter((c) => c.status === 'not_eligible')
              .map((c) => <div key={c.termId} className="text-gray-500">💡 {c.reason}</div>)}
          </div>
        )}

        <div className="text-xs text-gray-500 mt-2">
          Нанесение: {fmt(item.print_total)} ₽
        </div>

        {/* Макет нанесения: загрузить PDF или взять из кабинета */}
        <div className="mt-3 border-t border-gray-100 pt-3">
          {item.layout ? (
            <div>
              <p className="text-sm">
                <span className="font-medium text-gray-800">{item.layout.fileName}</span>
                <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                  {item.layout.source === 'library' ? 'из кабинета' : 'загружен'}
                </span>
              </p>
              {check && (
                check.ok ? (
                  <p className="text-xs text-green-700 mt-1 font-medium">
                    ✅ Соответствует техническим требованиям «{spec?.name}»
                  </p>
                ) : (
                  <p className="text-xs text-red-600 mt-1 font-medium">
                    ⚠️ Есть несоответствия техническим требованиям «{spec?.name}»
                  </p>
                )
              )}
              {check && <IssueList issues={check.issues} openByDefault={!check.ok} />}
              <button onClick={removeLayout} className="text-xs text-gray-500 hover:text-red-600 mt-1 underline">
                Убрать макет
              </button>
            </div>
          ) : (
            <div className="text-xs text-gray-600">
              <p className="mb-1.5">Макет не приложен — без него логотип проверит технолог «Проект 111».</p>
              <div className="flex flex-wrap items-center gap-2">
                <label className={'px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ' +
                  (busy ? 'bg-gray-200 text-gray-400' : 'bg-primary text-white hover:bg-[var(--palette-primary-hover)]')}>
                  {busy ? 'Проверяем…' : 'Загрузить PDF'}
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    disabled={busy}
                    onChange={(e) => uploadLayout(e.target.files?.[0])}
                  />
                </label>
                <button
                  onClick={() => setShowLibrary(!showLibrary)}
                  disabled={busy || !customerId || library.length === 0}
                  title={!customerId ? 'Выберите клиента в шапке' : library.length === 0 ? 'В кабинете нет сохранённых макетов' : ''}
                  className={'px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ' +
                    (busy || !customerId || library.length === 0
                      ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                      : 'border-gray-300 text-gray-700 hover:border-primary hover:text-primary')}
                >
                  Из кабинета{library.length ? ` (${library.length})` : ''}
                </button>
              </div>
              {showLibrary && (
                <select
                  onChange={(e) => pickFromLibrary(library.find((l) => l.layoutId === e.target.value))}
                  defaultValue=""
                  className="mt-2 px-2 py-1.5 border border-gray-300 rounded-lg text-xs bg-white max-w-full"
                >
                  <option value="" disabled>Выберите сохранённый макет…</option>
                  {library.map((l) => (
                    <option key={l.layoutId + l.techId} value={l.layoutId}>
                      {l.fileName} — {l.techName}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
        </div>
      </div>

      <div className="flex flex-row sm:flex-col justify-between sm:justify-center items-center sm:items-end min-w-[130px]">
        <div className="text-xl font-bold text-primary">
          {fmt((pricedLine ? pricedLine.total : 0) + Number(item.print_total))} ₽
        </div>
        <button
          onClick={() => onRemove(item.cartItemId)}
          className="text-sm text-red-600 hover:underline mt-2"
        >
          Удалить
        </button>
      </div>
    </div>
  );
}

export default function CartPage() {
  const {
    cart, removeFromCart, clearCart, totalPositions, totalQuantity, isLoaded, updateItem,
    priced, isPricing, priceError, priceCart,
    goodsTotal, printTotal, totalAmount, savings, warnings,
  } = useCart();
  const { customerId, isLoaded: customersLoaded } = useCustomer();
  const [order, setOrder] = useState(null);
  const [draft, setDraft] = useState(null);
  const [launchError, setLaunchError] = useState(null);
  const [layoutIssues, setLayoutIssues] = useState(null); // ответ layout_issues → диалог
  const [methodSpecs, setMethodSpecs] = useState([]);
  const [library, setLibrary] = useState([]);

  useEffect(() => {
    if (isLoaded && customersLoaded) priceCart(customerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, customersLoaded, customerId, cart.length]);

  // Технологии нанесения корзины: методы прототипа с назначенными ТТ (silk/laser/dtf/embroidery).
  useEffect(() => {
    fetch(API + '/api/layout/specs')
      .then((res) => res.json())
      .then((data) => {
        const list = (data.technologies || []).filter((t) => t.prototypeMethod);
        if (list.length) setMethodSpecs(list);
      })
      .catch(() => {});
  }, []);

  // Библиотека макетов кабинета — для прикрепления «Из кабинета».
  useEffect(() => {
    if (!customerId) { setLibrary([]); return; }
    fetch(`${API}/api/layout/library?customerId=${encodeURIComponent(customerId)}`)
      .then((res) => res.json())
      .then((list) => setLibrary(Array.isArray(list) ? list : []))
      .catch(() => setLibrary([]));
  }, [customerId]);

  const launchLines = () =>
    cart.map((i) => ({
      sku: i.product_id,
      qty: i.quantity,
      ...(i.layout
        ? { imprint: { techId: i.layout.techId, layoutId: i.layout.layoutId, source: i.layout.source } }
        : {}),
    }));

  const handleLaunch = async (decision) => {
    setLaunchError(null);
    setLayoutIssues(null);
    try {
      const res = await fetch(API + '/api/order/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId,
          lines: launchLines(),
          ...(decision ? { layoutDecision: decision } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.reason || data.error || 'HTTP ' + res.status);
      if (data.status === 'layout_issues') {
        // Несоответствия ТТ: заказ не оформлен — клиент решает, как поступить.
        setLayoutIssues(data);
        return;
      }
      setOrder(data);
    } catch (e) {
      setLaunchError(e.message);
    }
  };

  // «Исправить макет»: заказ не оформляется, корзина сохраняется в черновики кабинета.
  const handleDraft = async () => {
    setLayoutIssues(null);
    setLaunchError(null);
    try {
      const res = await fetch(API + '/api/order/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, lines: launchLines() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      setDraft(data);
    } catch (e) {
      setLaunchError(e.message);
    }
  };

  // Цены товара строки — из ответа движка, по product_id
  const pricedLine = (item) =>
    priced?.lines?.find((l) => String(l.product_id) === String(item.product_id)) || null;

  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');

  if (!isLoaded) {
    return <div className="min-h-screen flex items-center justify-center text-gray-600">Загрузка корзины...</div>;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title={'Корзина' + (totalPositions > 0 ? ' (' + totalPositions + ' поз.)' : '')}
        backHref="/"
        backLabel="← В каталог"
      />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {cart.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-xl text-gray-600 mb-4">Корзина пуста</p>
            <Link href="/" className="text-primary hover:underline">Перейти в каталог</Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

            <div className="lg:col-span-2 space-y-4">
              {cart.map((item) => (
                <LineCard
                  key={item.cartItemId}
                  item={item}
                  pricedLine={pricedLine(item)}
                  methodSpecs={methodSpecs.length ? methodSpecs : fallbackSpecs(item)}
                  library={library}
                  customerId={customerId}
                  onUpdate={updateItem}
                  onRemove={removeFromCart}
                />
              ))}

              <button onClick={clearCart} className="text-sm text-gray-500 hover:text-gray-700 underline">
                Очистить корзину
              </button>
            </div>

            <div className="lg:col-span-1">
              <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200 sticky top-4">
                <h2 className="text-xl font-bold text-gray-900 mb-4">Ваш заказ</h2>
                <div className="space-y-3 mb-6">
                  <div className="flex justify-between text-gray-600">
                    <span>Позиций:</span>
                    <span>{totalPositions}</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Всего изделий:</span>
                    <span>{totalQuantity} шт.</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Товары:</span>
                    <span>{fmt(goodsTotal)} ₽</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Нанесение:</span>
                    <span>{fmt(printTotal)} ₽</span>
                  </div>
                  {savings > 0 && (
                    <div className="flex justify-between text-green-700">
                      <span>Выгода клиента:</span>
                      <span>−{fmt(savings)} ₽</span>
                    </div>
                  )}
                  {warnings.map((w, idx) => (
                    <div key={idx} className="bg-yellow-50 text-yellow-800 px-3 py-2 rounded-lg text-xs border border-yellow-200">
                      ⚠️ {w}
                    </div>
                  ))}
                  {isPricing && <p className="text-xs text-gray-500">Пересчитываем цены…</p>}
                  {priceError && (
                    <p className="text-xs text-red-600">Ошибка расценки: {priceError}. Цены могут быть неточными.</p>
                  )}
                  {!customerId && (
                    <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                      Выберите клиента в шапке — договор и акции применяются к ценам.
                    </p>
                  )}
                  <div className="flex justify-between text-2xl font-bold text-gray-900 pt-4 border-t border-gray-200">
                    <span>Итого:</span>
                    <span className="text-primary">{fmt(totalAmount)} ₽</span>
                  </div>
                </div>

                <button
                  onClick={() => handleLaunch(null)}
                  disabled={!customerId || !priced || isPricing}
                  className={'w-full py-3 font-medium rounded-lg text-white transition-colors ' +
                    (customerId && priced && !isPricing ? 'bg-primary hover:bg-[var(--palette-primary-hover)]' : 'bg-gray-300 cursor-not-allowed')}
                >
                  Запустить заказ
                </button>

                {order && (
                  <div className="mt-4 text-sm space-y-1">
                    <p className="font-medium text-gray-900">
                      {order.status === 'launched' ? '✅ Заказ запущен' : '⏳ ' + order.reason}
                    </p>
                    {order.needsLayoutRevision && (
                      <p className="text-xs text-orange-700 bg-orange-50 border border-orange-200 rounded-lg px-3 py-2">
                        ⚠️ Требуется доработка макета — технолог свяжется по несоответствиям.
                      </p>
                    )}
                    <p className="text-xs text-gray-500">
                      Цены зафиксированы {order.fixedAt}: {fmt(order.total)} ₽. Дальше условия не изменят заказ.
                    </p>
                    <Link href="/account" className="text-xs text-primary hover:underline">Заказ — в кабинете →</Link>
                  </div>
                )}
                {draft && (
                  <div className="mt-4 text-sm space-y-1">
                    <p className="font-medium text-gray-900">✅ Корзина сохранена в черновике {draft.id}</p>
                    <p className="text-xs text-gray-500">
                      Заказ не оформлен. Исправьте макеты и продолжите — черновик ждёт в кабинете.
                    </p>
                    <Link href="/account" className="text-xs text-primary hover:underline">Черновик — в кабинете →</Link>
                  </div>
                )}
                {launchError && <p className="mt-3 text-xs text-red-600">{launchError}</p>}

                <p className="text-xs text-gray-500 mt-4 text-center">
                  Строки без макета проверит технолог «Проект 111».
                </p>
              </div>
            </div>

          </div>
        )}
      </main>

      {/* Диалог несоответствий: «Исправить макет» или «Отправить на доработку» */}
      {layoutIssues && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl">
            <h3 className="text-xl font-bold text-gray-900">Макеты не соответствуют техническим требованиям</h3>
            <p className="text-sm text-gray-600 mt-1">
              Заказ пока не оформлен. Исправьте макеты и загрузите их снова — или оформите заказ
              «на доработку»: технолог поможет привести макеты в порядок.
            </p>
            <div className="mt-4 space-y-3 max-h-[50vh] overflow-auto">
              {layoutIssues.lines
                .filter((l) => l.imprint)
                .map((l, idx) => {
                  const item = cart.find((i) => String(i.product_id) === String(l.sku) || i.cartItemId.includes(String(l.sku)));
                  return (
                    <div key={idx} className="border border-red-200 bg-red-50 rounded-xl p-3">
                      <p className="text-sm font-medium text-gray-900">
                        {item ? item.product_name : 'Товар ' + l.sku}
                        <span className="text-gray-500"> — {l.imprint.techName}</span>
                      </p>
                      <IssueList issues={l.imprint.report.issues} openByDefault />
                    </div>
                  );
                })}
            </div>
            <div className="mt-5 flex flex-col sm:flex-row gap-3">
              <button
                onClick={handleDraft}
                className="flex-1 py-2.5 rounded-lg border border-gray-300 text-gray-800 font-medium hover:border-gray-400"
              >
                Исправить макет — сохранить корзину в черновики
              </button>
              <button
                onClick={() => handleLaunch('send-for-revision')}
                className="flex-1 py-2.5 rounded-lg bg-primary text-white font-medium hover:bg-[var(--palette-primary-hover)]"
              >
                Отправить на доработку — оформить заказ
              </button>
            </div>
            <button
              onClick={() => setLayoutIssues(null)}
              className="mt-3 w-full text-xs text-gray-500 hover:text-gray-700 underline"
            >
              Вернуться в корзину
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Пока каталог ТТ грузится, селектор не пустует: показываем сохранённый метод строки.
function fallbackSpecs(item) {
  return [{ id: item?.layout?.techId || '', prototypeMethod: item?.print_method_code, name: item?.print_method_name || item?.print_method_code }];
}
