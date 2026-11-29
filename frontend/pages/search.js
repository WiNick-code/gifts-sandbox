import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import Header from '../components/Header';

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

    fetch(process.env.NEXT_PUBLIC_API_URL + '/api/search?q=' + encodeURIComponent(q))
      .then(res => {
        if (!res.ok) {
          throw new Error('HTTP ' + res.status);
        }
        return res.json();
      })
      .then(data => {
        console.log('Search response:', data); // Для отладки
        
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

  const renderHighlighted = (text, highlight) => {
    if (!text) return '';
    if (!highlight || !highlight[0]) return text;
    return <span dangerouslySetInnerHTML={{ __html: highlight[0] }} />;
  };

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
            <p className="text-gray-600 text-lg">Ищем...</p>
          </div>
        ) : error ? (
          <div className="text-center py-12">
            <p className="text-red-600 text-lg mb-2">Ошибка поиска</p>
            <p className="text-gray-600">{error}</p>
            <p className="text-sm text-gray-500 mt-4">Проверьте логи backend</p>
          </div>
        ) : results.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-gray-600 text-lg">Ничего не найдено</p>
            <p className="text-gray-500 mt-2">Попробуйте изменить запрос</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
            {results.map(p => {
              const id = p.id || Math.random();
              const name = p.name || 'Без названия';
              const brand = p.brand || '';
              const category = p.category || '';
              const price = Number(p.price) || 0;

              return (
                <Link
                  key={id}
                  href={'/product/' + id}
                  className="block bg-white rounded-lg shadow-sm hover:shadow-md transition-shadow border border-gray-200 overflow-hidden"
                >
                  <div className="aspect-square bg-gray-100 flex items-center justify-center">
                    <span className="text-gray-400 text-4xl">📷</span>
                  </div>
                  <div className="p-4">
                    <h3 className="text-lg font-medium text-gray-900 mb-1">
                      {renderHighlighted(name, p.highlight && p.highlight.name)}
                    </h3>
                    {brand && (
                      <p className="text-sm text-gray-600 mb-1">
                        {renderHighlighted(brand, p.highlight && p.highlight.brand)}
                      </p>
                    )}
                    {category && (
                      <p className="text-xs text-gray-500 mb-2">{category}</p>
                    )}
                    <p className="text-xl font-bold text-primary">
                      {price.toLocaleString('ru-RU')} ₽
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}