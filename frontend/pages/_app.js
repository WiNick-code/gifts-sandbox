import '../styles/globals.css';
import { CartProvider } from '../context/CartContext';
import { CustomerProvider } from '../context/CustomerContext';

export default function App({ Component, pageProps }) {
  return (
    <CustomerProvider>
      <CartProvider>
        <Component {...pageProps} />
      </CartProvider>
    </CustomerProvider>
  );
}
