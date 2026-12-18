import Link from 'next/link';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import Header from '../components/Header';
import IssueList from '../components/IssueList';
import Monogram from '../components/Monogram';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';
import { api, fetchLibrary, calculateImprint, layoutFileUrl } from '../lib/api';
import { pricedLineAt } from '../lib/priced-line';

const MAX_PDF = 25 * 1024 * 1024;

// Корзина и внешние модули. Цены считает движок на бэкенде, цену нанесения — калькулятор,
// а макеты — внешний модуль проверки макетов (layout-service): сайт не проверяет PDF сам.
//
// Сценарий макетов (по требованиям) ведёт модуль, корзина показывает его состояние:
//   • макет прошёл проверку → оформление разрешено, макет присоединяется к заказу;
//   • есть несоответствия → оформление запрещено, клиент выбирает одно из двух:
//       — «Сохранить корзину без макета»: макеты с ошибками снимаются, отчёт остаётся,
//         проверку можно запустить снова (новый файл или тот же) — сколько угодно раз;
//       — «Оформить заказ с доработкой макета»: только после согласия с условиями
//         доработки — заказ уходит дизайнерам поставщика вместе с макетами и отчётами.
// Разрешение на оформление выдаёт модуль, и спрашивает его бэкенд, а не фронт.

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });

const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
// Дата фиксации цен в заказе — день (YYYY-MM-DD): время у неё показывать нечего
const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? d.toLocaleDateString('ru-RU', { dateStyle: 'short' })
    : d.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
};

function UploadButton({ busy, disabled, onFile, children }) {
  return (
    <label
      className={
        'px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ' +
        (busy || disabled ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-primary text-on-accent hover:bg-[var(--palette-primary-hover)]')
      }
    >
      {busy ? 'Проверяем макет…' : children}
      <input
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        disabled={busy || disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // тот же файл можно выбрать снова
          onFile(file);
        }}
      />
    </label>
  );
}

// ---- строка корзины ----
function LineCard({
  item, pricedLine, preset, groups, line, moduleReady, settled, library, customerId,
  onUpdate, onAttach, onDetach, onRecheck, onRemove,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showLibrary, setShowLibrary] = useState(false);

  const layout = line?.layout;
  const check = layout?.state === 'attached' ? layout.check : layout?.state === 'detached' ? layout.lastCheck : null;
  const ownLibrary = library.filter((l) => l.presetId === preset?.id);
  const applied = pricedLine?.applied;

  const run = async (fn) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Смена технологии: пресет техтребований — из каталога модуля, цена нанесения — из
  // калькулятора (у технологии без метода калькулятора цену назовёт менеджер). Макет
  // строки модуль перепроверит по новым требованиям сам (отчёт помечается устаревшим).
  const changePreset = async (presetId) => {
    const next = groups.flatMap(([, list]) => list).find((p) => p.id === presetId);
    const method = next?.preset.prototypeMethod ?? null;
    await run(async () => {
      const calc = method
        ? await calculateImprint({ productId: item.product_id, method, quantity: item.quantity, colors: Number(item.colors) || 1 })
        : null;
      onUpdate(item.cartItemId, {
        presetId,
        print_method_code: method,
        print_method_name: next?.preset.name ?? presetId,
        print_price_per_unit: calc ? calc.price_per_unit : 0,
        setup_fee: calc ? calc.setup_fee : 0,
        print_total: calc ? Number(calc.total_price) || 0 : 0,
        production_days: calc ? calc.production_days : 0,
      });
    });
  };

  const upload = async (file) => {
    if (!file) return;
    if (file.size > MAX_PDF) {
      setError('Файл больше 25 МБ');
      return;
    }
    setShowLibrary(false);
    // PDF уходит в модуль проверки base64 внутри JSON; проверка — там же
    await run(async () => {
      await onAttach(item.cartItemId, { pdfBase64: await fileToBase64(file), fileName: file.name });
    });
  };

  const pickFromLibrary = async (entry) => {
    setShowLibrary(false);
    if (!entry) return;
    await run(() => onAttach(item.cartItemId, { layoutId: entry.layoutId }));
  };

  // «Из кабинета» — макеты, проверенные для технологии строки; список раскрывается под кнопкой.
  const libraryPicker = ownLibrary.length > 0 && customerId && (
    <>
      <button
        onClick={() => setShowLibrary(!showLibrary)}
        disabled={busy || !moduleReady}
        className="px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-300 text-gray-700 hover:border-primary hover:text-primary disabled:bg-gray-100 disabled:text-gray-400 disabled:border-gray-200 disabled:cursor-not-allowed transition-colors"
      >
        Из кабинета ({ownLibrary.length})
      </button>
      {showLibrary && (
        <select
          onChange={(e) => pickFromLibrary(ownLibrary.find((l) => l.layoutId === e.target.value))}
          defaultValue=""
          aria-label="Макет из кабинета"
          className="px-2 py-1.5 border border-gray-300 rounded-lg text-xs bg-panel max-w-full"
        >
          <option value="" disabled>Выберите сохранённый макет…</option>
          {ownLibrary.map((l) => (
            <option key={l.layoutId} value={l.layoutId}>{l.fileName}</option>
          ))}
        </select>
      )}
    </>
  );

  return (
    <div className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200 flex flex-col sm:flex-row gap-6">
      <Link href={'/product/' + item.product_id} className="self-start" aria-label={item.product_name + ' — открыть карточку'}>
        <Monogram name={item.product_name} className="w-32 h-32 rounded-xl text-[26px]" />
      </Link>

      <div className="flex-1">
        <Link href={'/product/' + item.product_id} className="text-lg font-bold text-gray-900 hover:text-primary">
          {item.product_name}
        </Link>

        {/* Технология нанесения — пресет техтребований из каталога модуля */}
        <label className="block text-sm text-gray-600 mt-2">
          Нанесение:
          <select
            value={preset?.id ?? ''}
            onChange={(e) => changePreset(e.target.value)}
            disabled={busy || groups.length === 0}
            aria-label="Технология нанесения"
            className="ml-2 px-2 py-1 border border-gray-300 rounded-lg text-sm bg-panel focus:ring-2 focus:ring-primary max-w-full"
          >
            {!preset && <option value="" disabled>технология недоступна — выберите другую</option>}
            {preset?.archived && <option value={preset.id}>{preset.preset.name} (в архиве)</option>}
            {groups.map(([group, list]) => (
              <optgroup key={group} label={group}>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>{p.preset.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {preset && !preset.archived && (
          <details className="mt-1 text-xs text-gray-500">
            <summary className="cursor-pointer select-none">
              Требования к макету: {preset.summary.length} параметров
              {preset.manualCount > 0 && `, ${preset.manualCount} пунктов проверит технолог`}
            </summary>
            <div className="flex flex-wrap gap-1 mt-1">
              {preset.summary.map((s) => (
                <span key={s} className="bg-gray-100 text-gray-600 rounded-full px-2 py-0.5">{s}</span>
              ))}
            </div>
          </details>
        )}
        {preset?.archived && (
          <p className="mt-1 text-xs px-2 py-1 rounded-lg bg-gray-50 text-gray-600 border border-gray-200 inline-block">
            Технология в архиве: эту корзину можно оформить с ней, для новых строк она не предлагается.
          </p>
        )}
        {/*
          «Технология недоступна» — только когда модуль уже ответил: пока сценарий
          вспоминает корзину, архивная технология строки ещё не показана.
        */}
        {!preset && settled && groups.length > 0 && (
          <p className="mt-1 text-xs px-2 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 inline-block">
            Технология строки больше не предлагается — выберите другую, чтобы продолжить.
          </p>
        )}

        <p className="text-sm text-gray-600 mt-1">
          Тираж: <span className="font-medium">{item.quantity} шт.</span>
          {' '}· Цветов: <span className="font-medium">{item.colors}</span>
          {item.production_days > 0 && <>{' '}· Срок: <span className="font-medium">{item.production_days} раб. дней</span></>}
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
              .map((c) => <div key={c.termId} className="text-gray-500">{c.reason}</div>)}
          </div>
        )}

        <div className="text-xs text-gray-500 mt-2">
          {/* метод калькулятора хранится в строке — цена верна и для архивной технологии */}
          {item.print_method_code || preset?.preset.prototypeMethod
            ? <>Нанесение: {fmt(item.print_total)} ₽</>
            : <>Нанесение: цену рассчитает менеджер — у этой технологии нет калькулятора</>}
        </div>

        {/* Макет нанесения: состояние — из сценария модуля */}
        {preset && (
          <div className="mt-3 border-t border-gray-100 pt-3">
            {layout?.state === 'attached' && (
              <div>
                <p className="text-sm">
                  <span className="font-medium text-gray-800">{layout.fileName}</span>
                  <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                    {layout.source === 'library' ? 'из кабинета' : 'загружен'}
                  </span>
                  {line.stale && <span className="ml-2 text-xs text-gray-500">требования изменились — перепроверяем…</span>}
                </p>
                {check && (check.ok ? (
                  <p className="text-xs text-green-700 mt-1 font-medium">
                    Соответствует техническим требованиям «{preset.preset.name}»
                  </p>
                ) : (
                  <p className="text-xs text-red-600 mt-1 font-medium">
                    Есть несоответствия требованиям «{preset.preset.name}» — с этим макетом заказ не оформить
                  </p>
                ))}
                {check && <IssueList issues={check.issues} openByDefault={!check.ok} />}
                <div className="flex flex-wrap items-center gap-3 mt-1 text-xs">
                  <UploadButton busy={busy} disabled={!moduleReady} onFile={upload}>Заменить макет</UploadButton>
                  <button onClick={() => run(() => onDetach(item.cartItemId))} disabled={busy || !moduleReady} className="text-gray-500 hover:text-red-600 underline disabled:text-gray-300">
                    Убрать макет
                  </button>
                </div>
              </div>
            )}

            {layout?.state === 'detached' && (
              <div className="border border-yellow-200 bg-yellow-50 rounded-lg p-3">
                <p className="text-sm font-medium text-gray-900">
                  Макет снят — корзина сохранена без макета
                </p>
                <p className="text-xs text-gray-600 mt-0.5">
                  {layout.fileName} · в прошлой проверке:{' '}
                  {check?.issues.filter((i) => i.severity === 'error').length ?? 0} несоответствий
                </p>
                {line.stale && (
                  <p className="text-xs text-orange-800 bg-orange-50 border border-orange-200 rounded-lg px-2 py-1.5 mt-2">
                    Этот отчёт — по технологии «{layout.lastCheck.presetId}», а сейчас строка — «{preset.preset.name}».
                    Нажмите «Проверить повторно»: тот же файл проверится по новым требованиям.
                  </p>
                )}
                {check && <IssueList issues={check.issues} />}
                {!line.stale && (
                  <p className="text-xs text-gray-600 mt-2">
                    Исправьте макет и загрузите снова — проверка запустится заново, и если макет пройдёт,
                    оформление будет разрешено с ним.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <UploadButton busy={busy} disabled={!moduleReady} onFile={upload}>Загрузить исправленный PDF</UploadButton>
                  <button
                    onClick={() => run(() => onRecheck(item.cartItemId))}
                    disabled={busy || !moduleReady}
                    title="Проверить тот же файл ещё раз — например, после изменения требований"
                    className="px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-300 text-gray-700 hover:border-primary hover:text-primary disabled:bg-gray-100 disabled:text-gray-400 disabled:border-gray-200 disabled:cursor-not-allowed transition-colors"
                  >
                    Проверить повторно
                  </button>
                  {libraryPicker}
                </div>
              </div>
            )}

            {(!layout || layout.state === 'none') && (
              <div className="text-xs text-gray-600">
                <p className="mb-1.5">
                  {moduleReady
                    ? 'Макет не приложен. Загрузите PDF — модуль проверит его по требованиям технологии; без макета логотип проверит технолог «Проект 111».'
                    : 'Макет не приложен.'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <UploadButton busy={busy} disabled={!moduleReady} onFile={upload}>Загрузить PDF</UploadButton>
                  {libraryPicker}
                </div>
              </div>
            )}
            {error && <p className="text-xs text-red-600 mt-2">{error}</p>}
          </div>
        )}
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

// ---- диалог: макеты с несоответствиями — выбор из двух вариантов ----
function BlockedDialog({ blocked, cart, busy, error, onSave, onOrder, onClose }) {
  const [agreed, setAgreed] = useState(false);
  const { terms } = blocked;
  const productOf = (lineId) => cart.find((i) => i.cartItemId === lineId)?.product_name ?? 'Товар';

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true" aria-labelledby="blocked-title">
      <div className="bg-panel rounded-2xl max-w-3xl w-full p-6 shadow-xl max-h-[92vh] overflow-y-auto">
        <h3 id="blocked-title" className="text-xl font-bold text-gray-900">Макеты не прошли проверку</h3>
        <p className="text-sm text-gray-600 mt-1">
          Заказ не оформлен: внешний модуль проверки запретил оформление с макетами, где есть несоответствия
          техническим требованиям. Выберите, как поступить.
        </p>

        <div className="mt-4 space-y-3">
          {blocked.verdict.failing.map((f) => (
            <div key={f.lineId} className="border border-red-200 bg-red-50 rounded-xl p-3">
              <p className="text-sm font-medium text-gray-900">
                {productOf(f.lineId)}
                <span className="text-gray-500 font-normal"> — {f.presetName} · {f.fileName}</span>
              </p>
              <IssueList issues={f.issues} openByDefault />
            </div>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-3">
          <section className="border border-gray-200 rounded-xl p-4 flex flex-col" aria-labelledby="opt-save">
            <h4 id="opt-save" className="font-semibold text-gray-900">Сохранить корзину без макета</h4>
            <p className="text-sm text-gray-600 mt-1">
              Макеты с несоответствиями снимутся со строк, корзина останется на месте — она будет ждать в
              личном кабинете. Исправьте макет и запустите проверку снова: сценарий повторится целиком.
            </p>
            <button
              onClick={onSave}
              disabled={busy}
              className="mt-4 py-2.5 rounded-lg border border-gray-300 text-gray-800 font-medium hover:border-gray-400 disabled:bg-gray-100 disabled:text-gray-400"
            >
              {busy ? 'Сохраняем…' : 'Сохранить корзину без макета'}
            </button>
          </section>

          <section className={'border rounded-xl p-4 flex flex-col' + (agreed ? ' border-[var(--palette-primary)]' : ' border-gray-200')} aria-labelledby="opt-revision">
            <h4 id="opt-revision" className="font-semibold text-gray-900">Оформить заказ с доработкой макета</h4>
            <p className="text-sm text-gray-600 mt-1">
              Заказ оформится с макетами как есть. Дизайнеры поставщика исправят перечисленные
              несоответствия и пришлют макет на утверждение.
            </p>
            <div className="mt-3 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3 whitespace-pre-line max-h-40 overflow-y-auto">
              {terms.text}
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-0.5"
              />
              <span>Оформляю заказ с доработкой макета и соглашаюсь с условиями доработки</span>
            </label>
            <button
              onClick={onOrder}
              disabled={!agreed || busy}
              title={agreed ? undefined : 'Сначала подтвердите согласие с условиями доработки'}
              className={'mt-4 py-2.5 rounded-lg text-on-accent font-medium ' +
                (agreed && !busy ? 'bg-primary hover:bg-[var(--palette-primary-hover)]' : 'bg-gray-300 cursor-not-allowed')}
            >
              {busy ? 'Оформляем…' : 'Оформить заказ с доработкой'}
            </button>
            {!agreed && (
              <p className="text-xs text-gray-500 mt-1">
                Согласие с условиями доработки обязательно — без него кнопка неактивна.
              </p>
            )}
          </section>
        </div>

        {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}

        <button
          onClick={onClose}
          className="mt-4 w-full text-xs text-gray-500 hover:text-gray-700 underline"
        >
          Вернуться в корзину
        </button>
      </div>
    </div>
  );
}

// Итог оформления: корзина после заказа очищается, поэтому подтверждение показываем
// на месте пустой корзины — с макетами заказа и ссылкой на файл макета.
function OrderResult({ order }) {
  const imprints = (order.lines ?? []).filter((l) => l.imprint);
  return (
    <div className="max-w-2xl mx-auto text-left bg-panel p-6 rounded-xl shadow-sm border border-gray-200 space-y-3">
      <p className="text-2xl font-bold text-gray-900">Заказ {order.id} запущен</p>
      <p className="text-sm text-gray-600">
        Цены зафиксированы {fmtDate(order.fixedAt)}: {fmt(order.total)} ₽. Дальше условия не изменят заказ.
      </p>
      {order.needsLayoutRevision && (
        <div className="text-sm text-orange-800 bg-orange-50 border border-orange-200 rounded-lg px-3 py-2">
          Требуется доработка макета: заказ оформлен с макетами как есть, дизайнеры поставщика
          исправят несоответствия и пришлют макет на утверждение. Согласие с условиями доработки
          (версия {order.revisionAgreement?.termsVersion}) записано в заказе.
        </div>
      )}
      {imprints.length > 0 && (
        <div>
          <p className="text-sm font-medium text-gray-900">Макеты в заказе:</p>
          <ul className="mt-1 text-sm text-gray-600 space-y-1">
            {imprints.map((l, idx) => (
              <li key={idx}>
                {l.name} — {l.imprint.presetName} · {l.imprint.fileName}{' '}
                {l.imprint.report?.ok === false && (
                  <span className="text-orange-700">(есть несоответствия — на доработке)</span>
                )}
                {' '}·{' '}
                <a href={layoutFileUrl(l.imprint.layoutId)} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                  открыть PDF
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-4 text-sm">
        <Link href="/account" className="text-primary hover:underline">Заказ — в личном кабинете →</Link>
        <Link href="/" className="text-gray-600 hover:underline">Вернуться в каталог</Link>
      </div>
    </div>
  );
}

export default function CartPage() {
  const {
    cart, cartId, removeFromCart, clearCart, replaceCart, totalPositions, totalQuantity, isLoaded, updateItem,
    priced, isPricing, priceError, priceCart,
    goodsTotal, printTotal, totalAmount, savings, warnings,
  } = useCart();
  const { customerId, isLoaded: customersLoaded } = useCustomer();
  const router = useRouter();

  const [presets, setPresets] = useState(null); // каталог модуля (активные пресеты); null — грузится
  const [moduleState, setModuleState] = useState('loading'); // loading | ready | unavailable | error
  const [scenario, setScenario] = useState(null); // сценарий макетов этой корзины (в модуле)
  const [verdict, setVerdict] = useState(null);
  const [scenarioError, setScenarioError] = useState(null);
  const [library, setLibrary] = useState([]);
  const [blocked, setBlocked] = useState(null); // { verdict, terms } → диалог двух вариантов
  const [busy, setBusy] = useState(false);
  const [launchError, setLaunchError] = useState(null);
  const [dialogError, setDialogError] = useState(null);
  const [order, setOrder] = useState(null);
  const [savedNotice, setSavedNotice] = useState(null);
  const requestSeq = useRef(0);
  const rechecking = useRef(false);

  useEffect(() => {
    if (isLoaded && customersLoaded) priceCart(customerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, customersLoaded, customerId, cart.length]);

  // Каталог технологий — активные пресеты модуля (созданные и правленные в его админке).
  useEffect(() => {
    let alive = true;
    api('/api/layout/presets')
      .then((data) => { if (alive) setPresets(Array.isArray(data.presets) ? data.presets : []); })
      .catch(() => { if (alive) setPresets([]); });
    return () => { alive = false; };
  }, []);

  // Библиотека макетов кабинета — для прикрепления «Из кабинета».
  useEffect(() => {
    if (!customerId) { setLibrary([]); return; }
    let alive = true;
    fetchLibrary(customerId)
      .then((list) => { if (alive) setLibrary(list); })
      .catch(() => { if (alive) setLibrary([]); });
    return () => { alive = false; };
  }, [customerId]);

  // Пресет строки: выбранный в строке — из каталога модуля, а если технологию архивировали,
  // из сценария (начатая корзина переживает архивацию: её можно оформить, новых строк
  // с этой технологией не бывает); для строк из карточки товара — пресет метода
  // нанесения (silk/laser/dtf/embroidery).
  const byId = useMemo(() => new Map((presets ?? []).map((p) => [p.id, p])), [presets]);
  // Технологии строк, которых уже нет в каталоге: модуль помнит их в сценарии.
  const retired = useMemo(() => {
    const map = new Map();
    for (const l of scenario?.lines ?? []) {
      if (l.presetId && !byId.has(l.presetId)) {
        map.set(l.presetId, { id: l.presetId, archived: true, summary: [], manualCount: 0, preset: { id: l.presetId, name: l.presetName, group: '' } });
      }
    }
    return map;
  }, [scenario, byId]);
  const byMethod = useMemo(
    () => new Map((presets ?? []).filter((p) => p.preset.prototypeMethod).map((p) => [p.preset.prototypeMethod, p])),
    [presets],
  );
  const presetOf = (item) => {
    if (item.presetId) return byId.get(item.presetId) || retired.get(item.presetId) || null;
    return byMethod.get(item.print_method_code) || null;
  };
  const groups = useMemo(() => {
    const map = new Map();
    for (const p of presets ?? []) {
      if (!map.has(p.preset.group)) map.set(p.preset.group, []);
      map.get(p.preset.group).push(p);
    }
    return [...map.entries()];
  }, [presets]);

  // Состав сценария: строка корзины → технология (пресет). Выбранная в строке технология
  // уходит в модуль и после архивации — модуль сам знает строку начатой корзины.
  // Ключ — чтобы синхронизироваться только при реальном изменении состава.
  const scenarioLines = useMemo(
    () => (presets == null ? null : cart.map((item) => ({ lineId: item.cartItemId, presetId: item.presetId || presetOf(item)?.id || null }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart, presets],
  );
  const linesKey = JSON.stringify(scenarioLines);

  const apply = (data) => {
    if (data.scenario) setScenario(data.scenario);
    if (data.verdict) setVerdict(data.verdict);
  };

  const scenarioPath = (tail) => `/api/layout/scenarios/${encodeURIComponent(scenario.id)}${tail}`;

  // Открыть (или взять открытым) сценарий корзины в модуле: после перезагрузки страницы
  // и с другого устройства строка помнит свой макет, его отчёт и решение по нему.
  useEffect(() => {
    if (!isLoaded || !customersLoaded || scenarioLines === null) return;
    if (!cart.length) {
      setScenario(null);
      setVerdict(null);
      return;
    }
    const seq = ++requestSeq.current;
    // Строке без технологии макет не проверить: модуль не спрашиваем, а сообщение
    // «выберите технологию» показывают сама строка и блок оформления.
    if (scenarioLines.some((l) => !l.presetId)) {
      setScenario(null);
      setVerdict(null);
      setScenarioError(null);
      setModuleState('ready');
      return;
    }
    api('/api/layout/scenarios', { method: 'POST', body: { cartId, customerId, lines: scenarioLines } })
      .then((data) => {
        if (seq !== requestSeq.current) return;
        apply(data);
        setModuleState('ready');
        setScenarioError(null);
      })
      .catch((e) => {
        if (seq !== requestSeq.current) return;
        setScenario(null);
        setVerdict(null);
        // 422 — модуль не принимает технологию строки (архивная для новой корзины):
        // это не сбой модуля, строка попросит выбрать другую
        const rejected = e.status === 422;
        setScenarioError(rejected ? null : e);
        setModuleState(rejected ? 'ready' : e.status === 503 || e.status === 502 ? 'unavailable' : 'error');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, customersLoaded, cartId, customerId, linesKey]);

  // Требования технологии изменились после проверки (админка поправила пресет): отчёт
  // строки устарел — перепроверяем тем же макетом, чтобы корзина показывала актуальное.
  // Только прикреплённые макеты: снятый решением «сохранить без макета» макет не возвращается
  // сам — клиент запускает его проверку явным действием.
  useEffect(() => {
    if (!scenario || rechecking.current) return;
    const stale = scenario.lines.filter((l) => l.stale && l.layout.state === 'attached');
    if (!stale.length) return;
    rechecking.current = true;
    (async () => {
      let data = null;
      for (const l of stale) {
        try {
          data = await api(scenarioPath(`/lines/${encodeURIComponent(l.lineId)}/recheck`), { method: 'POST' });
        } catch {
          break; // покажем устаревший отчёт; при оформлении модуль всё равно перепроверит
        }
      }
      if (data) apply(data);
      rechecking.current = false;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario]);

  // Вернуться к корзине, сохранённой без макета (из личного кабинета): состав — с бэкенда.
  useEffect(() => {
    if (!isLoaded || !router.isReady || !router.query.resume) return;
    const id = String(router.query.resume);
    api('/api/carts/saved/' + encodeURIComponent(id) + (customerId ? '?customerId=' + encodeURIComponent(customerId) : ''))
      .then((saved) => {
        // та же корзина уже открыта — ничего заменять не нужно (иначе спросим)
        const same = saved.lines.length === cart.length && saved.lines.every((l) => cart.some((c) => c.cartItemId === l.cartItemId));
        if (!same && cart.length && !window.confirm('Заменить текущую корзину сохранённой без макета?')) return;
        replaceCart(saved.lines, saved.cartId);
      })
      .catch((e) => setLaunchError('Не удалось открыть сохранённую корзину: ' + e.message))
      .finally(() => router.replace('/cart', undefined, { shallow: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, router.isReady]);

  // ---- действия со сценарием ----
  // После любого действия с макетом сообщение о сохранённой корзине устаревает.
  const mutate = async (path, options) => {
    const data = await api(path, options);
    apply(data);
    setSavedNotice(null);
    return data;
  };
  const attach = (lineId, body) => mutate(scenarioPath(`/lines/${encodeURIComponent(lineId)}/layout`), { method: 'PUT', body });
  const detach = (lineId) => mutate(scenarioPath(`/lines/${encodeURIComponent(lineId)}/layout`), { method: 'DELETE' });
  const recheck = (lineId) => mutate(scenarioPath(`/lines/${encodeURIComponent(lineId)}/recheck`), { method: 'POST' });

  const launchLines = () =>
    cart.map((i) => ({ sku: i.product_id, qty: i.quantity, lineId: i.cartItemId, presetId: presetOf(i)?.id ?? null }));

  // Запуск заказа. Бэкенд сам спрашивает разрешение у модуля; если оформление запрещено,
  // ответ содержит вердикт и условия доработки — показываем выбор из двух вариантов.
  const launch = async (extra) => {
    const data = await api('/api/order/launch', {
      method: 'POST',
      body: {
        customerId,
        cartId,
        scenarioId: scenario?.id ?? null,
        lines: launchLines(),
        ...extra,
      },
    });
    if (data.status === 'layout_blocked') {
      apply(data);
      setBlocked({ verdict: data.verdict, terms: data.terms });
      return null;
    }
    return data;
  };

  const finishOrder = (data) => {
    setOrder(data);
    setBlocked(null);
    setSavedNotice(null);
    clearCart();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const checkout = async () => {
    setBusy(true);
    setLaunchError(null);
    setOrder(null);
    try {
      const data = await launch({});
      if (data) finishOrder(data);
    } catch (e) {
      setLaunchError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Вариант 1: сохранить корзину без макета — макеты с ошибками снимаются, корзина
  // запоминается (личный кабинет), проверку можно запустить снова.
  const saveWithoutLayout = async () => {
    setBusy(true);
    setDialogError(null);
    try {
      const data = await api(scenarioPath('/decisions'), {
        method: 'POST',
        body: { decision: 'save-without-layout', customerId, cart: { lines: cart } },
      });
      setBlocked(null);
      apply(data);
      setSavedNotice({
        id: data.savedCart?.id ?? null,
        detached: data.verdict?.detached ?? 0,
      });
    } catch (e) {
      setDialogError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Вариант 2: оформить заказ с доработкой — только с согласием на условия доработки.
  const orderWithRevision = async () => {
    setBusy(true);
    setDialogError(null);
    try {
      const data = await launch({ layoutDecision: 'order-with-revision', termsVersion: blocked.terms.version });
      if (!data) setDialogError('Состав корзины или макеты изменились — посмотрите список несоответствий заново.');
      else finishOrder(data);
    } catch (e) {
      if (e.code === 'terms-mismatch') {
        // условия доработки изменились — читаем заново и спрашиваем согласие ещё раз
        setDialogError(e.message);
        try {
          const fresh = await api(scenarioPath('/resolve'), { method: 'POST' });
          if (!fresh.allowed) setBlocked({ verdict: fresh.verdict, terms: fresh.terms });
        } catch {
          setLaunchError(e.message);
        }
      } else {
        setDialogError(e.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const missingPreset = presets != null && moduleState !== 'loading' && cart.some((item) => !presetOf(item));
  const scenarioReady = moduleState === 'ready' && scenario != null;
  const canCheckout = Boolean(customerId && priced && !isPricing && cart.length && !busy && !missingPreset);

  if (!isLoaded) {
    return <div className="min-h-screen flex items-center justify-center text-gray-600">Загрузка корзины...</div>;
  }

  const failingCount = verdict?.failing?.length ?? 0;

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title={'Корзина' + (totalPositions > 0 ? ' (' + totalPositions + ' поз.)' : '')}
        backHref="/"
        backLabel="← В каталог"
      />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {cart.length === 0 ? (
          order ? (
            <div className="py-10">
              <OrderResult order={order} />
            </div>
          ) : (
            <div className="text-center py-16">
              <p className="text-xl text-gray-600 mb-4">Корзина пуста</p>
              <Link href="/" className="text-primary hover:underline">Перейти в каталог</Link>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

            <div className="lg:col-span-2 space-y-4">
              {/* состояние внешнего модуля: без него макеты недоступны, оформление без макетов работает */}
              {moduleState === 'unavailable' && (
                <div className="text-sm text-gray-700 bg-yellow-50 border border-yellow-200 rounded-lg px-4 py-3" role="status">
                  Модуль проверки макетов недоступен: загрузить и проверить макет сейчас нельзя.
                  Оформление корзины без макетов работает.
                </div>
              )}
              {moduleState === 'error' && scenarioError && (
                <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3" role="alert">
                  Модуль проверки макетов: {scenarioError.message}
                </div>
              )}

              {cart.map((item, index) => (
                <LineCard
                  key={item.cartItemId}
                  item={item}
                  pricedLine={pricedLineAt(priced, index, item)}
                  preset={presetOf(item)}
                  groups={groups}
                  line={scenario?.lines.find((l) => l.lineId === item.cartItemId) ?? null}
                  moduleReady={scenarioReady}
                  settled={moduleState !== 'loading'}
                  library={library}
                  customerId={customerId}
                  onUpdate={updateItem}
                  onAttach={attach}
                  onDetach={detach}
                  onRecheck={recheck}
                  onRemove={removeFromCart}
                />
              ))}

              <button onClick={clearCart} className="text-sm text-gray-500 hover:text-gray-700 underline">
                Очистить корзину
              </button>
            </div>

            <div className="lg:col-span-1">
              <div className="bg-panel p-6 rounded-xl shadow-sm border border-gray-200 sticky top-4">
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
                      {w}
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

                  {/* вердикт модуля по макетам корзины */}
                  {moduleState === 'ready' && verdict && (
                    <div className={
                      'text-xs rounded-lg px-3 py-2 border ' +
                      (verdict.blocked
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-gray-50 text-gray-700 border-gray-200')
                    } role="status">
                      {verdict.blocked
                        ? `${failingCount} ${failingCount === 1 ? 'макет не прошёл' : 'макета не прошли'} проверку — оформление с ${failingCount === 1 ? 'ним' : 'ними'} запрещено`
                        : verdict.attached > 0
                          ? `Макеты: ${verdict.attached} ${verdict.attached === 1 ? 'прошёл' : 'прошли'} проверку — оформление разрешено`
                          : 'Макетов нет — строки проверит технолог'}
                      {verdict.detached > 0 && ` · ${verdict.detached} ${verdict.detached === 1 ? 'макет снят' : 'макета сняты'} (корзина без макета)`}
                      {verdict.iteration > 1 && ` · попытка ${verdict.iteration}`}
                      {verdict.blocked && ' — нажмите «Запустить заказ», чтобы выбрать вариант.'}
                    </div>
                  )}
                  {missingPreset && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      В корзине есть строка с недоступной технологией — выберите другую в строке.
                    </p>
                  )}
                  <div className="flex justify-between text-2xl font-bold text-gray-900 pt-4 border-t border-gray-200">
                    <span>Итого:</span>
                    <span className="text-primary">{fmt(totalAmount)} ₽</span>
                  </div>
                </div>

                <button
                  onClick={checkout}
                  disabled={!canCheckout}
                  className={'w-full py-3 font-medium rounded-lg text-on-accent transition-colors ' +
                    (canCheckout ? 'bg-primary hover:bg-[var(--palette-primary-hover)]' : 'bg-gray-300 cursor-not-allowed')}
                >
                  {busy ? 'Оформляем…' : 'Запустить заказ'}
                </button>

                {/* КП: та же корзина — в черновик коммерческого предложения для клиента покупателя */}
                <Link
                  href="/proposals/new"
                  className="block w-full mt-3 py-3 font-medium rounded-lg text-center border border-gray-300 text-gray-700 hover:border-gray-500 transition-colors"
                >
                  Оформить КП
                </Link>

                {savedNotice && (
                  <div className="mt-4 text-sm space-y-1" role="status">
                    <p className="font-medium text-gray-900">Корзина сохранена без макета</p>
                    <p className="text-xs text-gray-500">
                      Макеты с несоответствиями сняты со строк; отчёты — в строках, чтобы было видно, что исправить.
                      Загрузите исправленный PDF — проверка запустится заново.
                      {savedNotice.id && <> Сохранённая корзина — в </>}
                      {savedNotice.id && <Link href="/account" className="text-primary hover:underline">личном кабинете</Link>}
                      {savedNotice.id && '.'}
                    </p>
                  </div>
                )}

                {launchError && <p className="mt-3 text-xs text-red-600" role="alert">{launchError}</p>}

                <p className="text-xs text-gray-500 mt-4 text-center">
                  Строки без макета проверит технолог «Проект 111».
                </p>
              </div>
            </div>

          </div>
        )}
      </main>

      {/* Макеты с несоответствиями: выбор из двух вариантов */}
      {blocked && scenario && (
        <BlockedDialog
          key={blocked.terms.version + ':' + blocked.verdict.failing.map((f) => f.lineId + f.layoutId).join(',')}
          blocked={blocked}
          cart={cart}
          busy={busy}
          error={dialogError}
          onSave={saveWithoutLayout}
          onOrder={orderWithRevision}
          onClose={() => { setBlocked(null); setDialogError(null); }}
        />
      )}
    </div>
  );
}
