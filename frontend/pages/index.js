import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Header from '../components/Header';

export default function Home() {
  const router = useRouter();
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  useEffect(() => {
    fetch(process.env.NEXT_PUBLIC_API_URL + '/api/categories')
      .then(res => res.json())
      .then(data => {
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
        const response = await fetch(
          process.env.NEXT_PUBLIC_API_URL + '/api/autocomplete?q=' + encodeURIComponent(value)
        );
        const data = await response.json();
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
        <form onSubmit={handleSearch} className="mb-8 relative">
          <div className="flex gap-3">
            <div className="flex-1 relative">
              <input
                type="text"
                value={query}
                onChange={handleQueryChange}
                onFocus={() => { if (suggestions.length > 0) setShowSuggestions(true); }}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                placeholder="Поиск: термокружка, ежедневник, Parker..."
                className="w-full px-4 py-3 text-base border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
              />

              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-64 overflow-y-auto">
                  {suggestions.map((suggestion, index) => (
                    <div
                      key={index}
                      onMouseDown={() => handleSuggestionClick(suggestion)}
                      className="px-4 py-3 hover:bg-gray-100 cursor-pointer border-b border-gray-100 last:border-b-0"
                    >
                      <div className="font-medium text-gray-900">{suggestion.name}</div>
                      <div className="text-sm text-gray-500">{suggestion.brand} · {suggestion.category}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button type="submit" className="px-6 py-3 bg-primary text-white font-medium rounded-lg hover:bg-[var(--palette-primary-hover)] transition-colors">
              Найти
            </button>
          </div>
        </form>

        <section>
          <h2 className="text-2xl font-semibold text-gray-900 mb-4">Категории</h2>
          {loading ? (
            <p className="text-gray-600">Загрузка...</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              {categories.map(cat => (
                <Link
                  key={cat}
                  href={'/catalog/' + encodeURIComponent(cat)}
                  className="block p-6 bg-white rounded-lg shadow-sm hover:shadow-md transition-shadow border border-gray-200"
                >
                  <h3 className="text-lg font-medium text-gray-900 text-center">{cat}</h3>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="bg-white border-t border-gray-200 mt-12">
        <div className="max-w-7xl mx-auto px-4 py-6 text-center text-gray-600 text-sm">
          Песочница архитектуры gifts.ru · 2026
        </div>
      </footer>
    </div>
  );
}