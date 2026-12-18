import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Header from '../../components/Header';
import { KpEmpty, KpPage, KpUiProvider, kpMessage, useKpUi } from '../../components/kp/KpUi';
import { useCart } from '../../context/CartContext';
import { useCustomer } from '../../context/CustomerContext';
import { createProposal, previewProposalCart } from '../../lib/api';

// Новое КП из корзины: состав корзины → расчёт на сервере (цены — движок условий, нанесение —
// правила калькулятора, наценка профиля) → «Создать КП» → конструктор. Строки уходят серверу
// в том же виде, что у корзины сайта: товар, техника нанесения, тираж, цвета.

// Демо-корзина — та же пятёрка, что и в статическом зеркале: DTF, шелкография в один и два цвета,
// гравировка и позиция без нанесения. В корзину сайта не кладётся — из неё сразу создаётся КП.
const DEMO_LINES = [
  { lineId: 'demo-1', sku: 'P-002', qty: 300, method: 'dtf', colors: 1 },
  { lineId: 'demo-2', sku: 'P-001', qty: 150, method: 'silk', colors: 1 },
  { lineId: 'demo-3', sku: 'P-011', qty: 200, method: 'silk', colors: 2 },
  { lineId: 'demo-4', sku: 'P-004', qty: 500, method: 'laser', colors: 1 },
  { lineId: 'demo-5', sku: 'P-031', qty: 200, method: null, colors: 1 },
];
const linesOfCart = (cart) =>
  cart.map((i) => ({
    lineId: i.cartItemId,
    product_id: i.product_id,
    qty: Number(i.quantity) || 0,
    method: i.print_method_code || null,
    colors: Number(i.colors) || 1,
  }));

function NewProposal() {
  const router = useRouter();
  const { cart, isLoaded: cartLoaded } = useCart();
  const { customerId, isLoaded } = useCustomer();
  const { toast } = useKpUi();
  const [demo, setDemo] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0); // счётчик перезапросов расчёта

  const lines = demo ? DEMO_LINES : cartLoaded ? linesOfCart(cart) : [];

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!isLoaded || !customerId || !lines.length) return undefined;
    let alive = true;
    previewProposalCart(customerId, lines)
      .then((p) => {
        if (alive) setPreview(p);
      })
      .catch((e) => {
        if (alive) setError(kpMessage(e));
      });
    return () => {
      alive = false;
    };
    // lines пересчитывается из корзины и демо-флажка — в зависимостях они; attempt — кнопка «Повторить»
  }, [isLoaded, customerId, demo, cartLoaded, cart, attempt]);

  const create = async () => {
    setBusy(true);
    try {
      const r = await createProposal(customerId, lines);
      router.push(`/proposals/${r.id}`);
    } catch (e) {
      toast(kpMessage(e), true);
      setBusy(false);
    }
  };

  let body = <p className="muted">Загружаем…</p>;
  if (isLoaded && !customerId) {
    body = (
      <KpEmpty title="Выберите клиента">
        <p className="muted">КП принадлежит покупателю: сначала выберите клиента в шапке.</p>
      </KpEmpty>
    );
  } else if (isLoaded && cartLoaded && !lines.length) {
    body = (
      <KpEmpty title="Корзина пуста">
        <p className="muted">
          Добавьте товары в каталоге или положите демо-корзину — в ней пять позиций: DTF, шелкография в один и два цвета,
          гравировка и позиция без нанесения.
        </p>
        <div className="acts" style={{ justifyContent: 'center' }}>
          <button type="button" className="primary" onClick={() => setDemo(true)}>
            Демо-корзина
          </button>
          <Link href="/">В каталог</Link>
        </div>
      </KpEmpty>
    );
  } else if (error) {
    body = (
      <div className="errbox" role="alert">
        {error}
        <button type="button" className="sm" style={{ marginLeft: 10 }} onClick={() => setAttempt((n) => n + 1)}>
          Повторить
        </button>
      </div>
    );
  } else if (preview) {
    body = (
      <div className="card" style={{ maxWidth: 720, margin: '0 auto' }}>
        <h2>Корзина → коммерческое предложение</h2>
        <p className="muted">
          Цены — для клиента «{preview.customerName}» на {preview.dateLabel}: {preview.note}. Наценку и шаблон можно изменить
          в конструкторе.
        </p>
        <div className="rows">
          {preview.rows.map((r) => (
            <div className="kv" key={r.position}>
              <span>
                {r.position}. {r.name} · {r.qtyLabel}
                {r.imprintName ? ` · ${r.imprintName}` : ' · без нанесения'}
              </span>
              <b>{r.totalLabel}</b>
            </div>
          ))}
        </div>
        <div className="grand" style={{ marginTop: 12 }}>
          <span>Итого в КП</span>
          <b>{preview.totalLabel}</b>
        </div>
        <div className="acts" style={{ marginTop: 16 }}>
          <button type="button" className="primary" disabled={busy} onClick={create}>
            {busy ? 'Создаём…' : 'Создать КП'}
          </button>
          {demo ? (
            <button type="button" onClick={() => setDemo(false)}>
              Моя корзина
            </button>
          ) : (
            <Link href="/cart">Изменить корзину</Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <Header
        title="Новое КП из корзины"
        subtitle="Спецификация корзины становится снимком: цены движка, нанесение по правилам калькулятора, тексты и картинки из карточек."
        backHref="/proposals"
        backLabel="← Мои КП"
      />
      <KpPage>
        <main className="band">
          <div className="wrap">{body}</div>
        </main>
      </KpPage>
    </>
  );
}

export default function NewProposalPage() {
  return (
    <KpUiProvider>
      <NewProposal />
    </KpUiProvider>
  );
}
