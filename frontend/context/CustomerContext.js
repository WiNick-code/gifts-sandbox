import { createContext, useContext, useState, useEffect } from 'react';

// Выбранный клиент: без понятия клиента движок не расценит корзину (договоры и акции
// адресованы клиентам/сегментам). Хранится в localStorage, как и корзина.
const KEY = 'gifts_customer';

const CustomerContext = createContext(null);

export function CustomerProvider({ children }) {
  const [customerId, setCustomerId] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved) setCustomerId(saved);
    } catch (e) {
      console.error('Не удалось прочитать выбранного клиента:', e);
    }
    fetch((process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/customers')
      .then((res) => res.json())
      .then((list) => setCustomers(Array.isArray(list) ? list : []))
      .catch(() => setCustomers([]))
      .finally(() => setIsLoaded(true));
  }, []);

  const select = (id) => {
    setCustomerId(id);
    try {
      if (id) localStorage.setItem(KEY, id);
      else localStorage.removeItem(KEY);
    } catch (e) {
      console.error('Не удалось сохранить клиента:', e);
    }
  };

  return (
    <CustomerContext.Provider value={{ customerId, customers, selectCustomer: select, isLoaded }}>
      {children}
    </CustomerContext.Provider>
  );
}

export function useCustomer() {
  const ctx = useContext(CustomerContext);
  if (!ctx) throw new Error('useCustomer должен использоваться внутри <CustomerProvider>');
  return ctx;
}
