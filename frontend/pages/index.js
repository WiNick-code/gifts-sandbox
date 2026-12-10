import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Header from '../components/Header';
import Monogram from '../components/Monogram';
import { fetchCategories, fetchAutocomplete } from '../lib/api';

// Стартовая страница — каталог по товарным группам и поиск: подсказки и результаты ищет
// Elasticsearch (без него — поиск по подстроке на бэкенде), товарная группа ведёт на товары.
// Статичный двойник этой страницы и её вида — web/catalog.html (#/).
export default function Home() {
  const router = useRouter();
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  useEffect(() => {
    fetchCategories()
      .then((data) => {
        setCategories(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleSearch = (e) => {
    e.preventDefault();
    if (query.trim().length > 0) {
      setShowSuggestions(false);
      router.push('/search?q=' + encodeURIComponent(query.trim()));
    }
  };

  const handleQueryChange = async (e) => {
    const value = e.target.value;
    setQuery(value);

    if (value.length >= 2) {
      try {
        const data = await fetchAutocomplete(value);
        setSuggestions(Array.isArray(data) ? data : []);
        setShowSuggestions(true);
      } catch (err) {
        console.error('Autocomplete error:', err);
        setSuggestions([]);
      }
    } else {
      setSuggestions([]);
      setShowSuggestions(false);
    }
  };

  const handleSuggestionClick = (suggestion) => {
    setQuery(suggestion.name);
    setShowSuggestions(false);
    router.push('/search?q=' + encodeURIComponent(suggestion.name));
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header
        title="Каталог подарков"
        subtitle="Песочница архитектуры · Next.js + Express + PostgreSQL + Redis + Elasticsearch"
      />

      <main className="max-w-7xl mx-auto px-4 py-8">
        <form onSubmit={handleSearch} className="flex gap-2.5 items-stretch mb-7">
          <div className="flex-1 relative">
            <input
              type="text"
              value={query}
              onChange={handleQueryChange}
              onFocus={() => { if (suggestions.length > 0) setShowSuggestions(true); }}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
              placeholder="Поиск: термокружка, ежедневник, Parker..."
              aria-label="Поиск по каталогу"
              className="w-full px-4 py-2 text-base border border-line rounded-lg bg-bg text-ink min-h-[40px] focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent"
            />

            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute z-10 w-full mt-1.5 bg-panel border border-line rounded-[10px] shadow-lg overflow-hidden">
                {suggestions.map((suggestion, index) => (
                  <div
                    key={index}
                    onMouseDown={() => handleSuggestionClick(suggestion)}
                    className="px-3.5 py-2 hover:bg-track cursor-pointer border-b border-line last:border-b-0"
                  >
                    <div className="font-medium text-ink">{suggestion.name}</div>
                    <div className="text-[13px] text-muted">{suggestion.brand} · {suggestion.category}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button type="submit" className="px-6 py-3 bg-primary text-on-accent font-semibold rounded-lg hover:bg-[var(--palette-primary-hover)] transition-colors">
            Найти
          </button>
        </form>

        <section>
          <h2 className="text-xl font-display font-bold text-ink mb-3">Категории</h2>
          {loading ? (
            <p className="text-muted">Загрузка...</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
              {categories.map(cat => (
                <Link
                  key={cat}
                  href={'/catalog/' + encodeURIComponent(cat)}
                  className="flex items-center gap-3 p-[18px] bg-panel rounded-2xl border border-line transition-colors hover:border-accent"
                >
                  <Monogram name={cat} tone="accent" className="w-[52px] h-[52px] rounded-xl" />
                  <span className="font-bold text-ink">{cat}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-line mt-12">
        <div className="max-w-7xl mx-auto px-4 py-6 text-center text-muted text-sm">
          Песочница архитектуры gifts.ru · 2026
        </div>
      </footer>
    </div>
  );
}
