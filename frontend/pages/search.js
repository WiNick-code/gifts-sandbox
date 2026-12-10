import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Header from '../components/Header';
import ProductCard from '../components/ProductCard';
import { searchProducts } from '../lib/api';

// Результаты поиска с подсветкой совпадений — та же сетка карточек, что на странице группы,
// поэтому товар из поиска тоже можно сразу положить в корзину.
// Статичный двойник — web/catalog.html (#/search?q=…).
export default function SearchPage() {
  const router = useRouter();
  const { q } = router.query;
  const [results, setResults] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searchTime, setSearchTime] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!q) return;

    setLoading(true);
    setError(null);
    const started = performance.now();

    searchProducts(q)
      .then(data => {
        // API возвращает { results: [...], total: N }
        const list = Array.isArray(data.results) ? data.results : [];
        const totalCount = data.total || list.length;

        setResults(list);
        setTotal(totalCount);
        setSearchTime(Math.round(performance.now() - started));
        setLoading(false);
      })
      .catch(err => {
        console.error('Search error:', err);
        setError(err.message);
        setLoading(false);
      });
  }, [q]);

  const subtitle = loading
    ? 'Ищем...'
    : error
    ? 'Ошибка: ' + error
    : 'Найдено товаров: ' + total + (searchTime !== null ? ' · ' + searchTime + ' мс' : '');

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title={'Поиск: ' + (q || '')}
        subtitle={subtitle}
        backHref="/"
        backLabel="← Назад к категориям"
      />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {loading ? (
          <div className="text-center py-12">
            <p className="text-muted text-lg">Ищем...</p>
          </div>
        ) : error ? (
          <div className="text-center py-12">
            <p className="text-red-600 text-lg mb-2">Ошибка поиска</p>
            <p className="text-muted">{error}</p>
            <p className="text-sm text-muted mt-4">Проверьте логи backend</p>
          </div>
        ) : results.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-muted text-lg">Ничего не найдено</p>
            <p className="text-muted mt-2">Попробуйте изменить запрос</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {results.map(p => (
              <ProductCard key={p.id} product={p} withCategory />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
