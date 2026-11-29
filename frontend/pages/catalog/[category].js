import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import Header from '../../components/Header';

export default function CategoryPage() {
  const router = useRouter();
  const { category } = router.query;
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!category) return;
    fetch(process.env.NEXT_PUBLIC_API_URL + '/api/products?category=' + encodeURIComponent(category))
      .then(res => res.json())
      .then(data => {
        setProducts(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [category]);

  return (
    <div className="min-h-screen bg-gray-50">
      <Header title={category || 'Категория'} backHref="/" backLabel="← Назад к категориям" />

      <main className="max-w-7xl mx-auto px-4 py-8">
        {loading ? (
          <p className="text-gray-600">Загрузка...</p>
        ) : products.length === 0 ? (
          <p className="text-gray-600">Товары не найдены</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
            {products.map(p => (
              <Link
                key={p.id}
                href={'/product/' + p.id}
                className="block bg-white rounded-lg shadow-sm hover:shadow-md transition-shadow border border-gray-200 overflow-hidden"
              >
                <div className="aspect-square bg-gray-100 flex items-center justify-center">
                  <span className="text-gray-400 text-4xl">📷</span>
                </div>
                <div className="p-4">
                  <h3 className="text-lg font-medium text-gray-900 mb-1">{p.name}</h3>
                  <p className="text-sm text-gray-600 mb-2">{p.brand}</p>
                  <p className="text-xl font-bold text-primary">
                    {Number(p.price).toLocaleString('ru-RU')} ₽
                  </p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}