import Link from 'next/link';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';
import PaletteToggle from './PaletteToggle';

// Шапка — тёмная лента, как на демо-страницах песочницы: фон --band из активной
// палитры, белый заголовок Red Hat Display, элементы управления — светлые на тёмном.
export default function Header({ title, subtitle, backHref, backLabel = '← Назад' }) {
  const { totalPositions } = useCart();
  const { customerId, customers, selectCustomer } = useCustomer();

  return (
    <header className="bg-[var(--band)] shadow-sm">
      <div className="max-w-7xl mx-auto px-4 py-6 flex justify-between items-start gap-4">
        <div>
          {backHref && (
            <Link href={backHref} className="text-white/75 hover:text-white hover:underline text-sm">
              {backLabel}
            </Link>
          )}
          <h1 className="font-display text-3xl font-bold text-white mt-1">{title}</h1>
          {subtitle && <p className="text-white/70 mt-1">{subtitle}</p>}
        </div>

        <div className="flex items-center gap-3 flex-shrink-0">
          {/* Клиент определяет договор и акции: цены в корзине зависят от выбора */}
          <label className="hidden sm:flex flex-col text-xs text-white/70">
            Я — клиент
            <select
              value={customerId || ''}
              onChange={(e) => selectCustomer(e.target.value || null)}
              className="mt-1 px-3 py-2 border border-white/30 rounded-lg text-sm text-white bg-white/10 focus:ring-2 focus:ring-white/50 [&>option]:text-gray-900"
            >
              <option value="">— выберите клиента —</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>

          <PaletteToggle />

          {/* Личный кабинет: проверка макетов, «Мои макеты», корзины без макета, заказы */}
          <Link href="/account" className="p-2 text-white/80 hover:text-white transition-colors flex-shrink-0" title="Личный кабинет">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
            </svg>
          </Link>

          <Link href="/cart" className="relative p-2 text-white/80 hover:text-white transition-colors">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
            </svg>
            {totalPositions > 0 && (
              <span className="absolute -top-1 -right-1 bg-[var(--accent)] text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">
                {totalPositions}
              </span>
            )}
          </Link>
        </div>
      </div>
    </header>
  );
}
