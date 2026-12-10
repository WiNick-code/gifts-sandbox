import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import Header from '../../components/Header';
import ProductCard from '../../components/ProductCard';
import { fetchProductsByCategory } from '../../lib/api';

// Товары товарной группы: сетка карточек; товар открывается в карточку или сразу
// кладётся в корзину. Статичный двойник — web/catalog.html (#/catalog/<группа>).
export default function CategoryPage() {
  const router = useRouter();
  const { category } = router.query;
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!category) return;
    setLoading(true);
    fetchProductsByCategory(category)
      .then((data) => {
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
          <p className="text-muted">Загрузка...</p>
        ) : products.length === 0 ? (
          <p className="text-muted">Товары не найдены</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {products.map(p => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
