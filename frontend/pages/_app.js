import Head from 'next/head';
import '../styles/globals.css';
// экраны коммерческих предложений: правила ограничены обёрткой .kp-app (components/kp)
import '../styles/kp.css';
import { CartProvider } from '../context/CartContext';
import { CustomerProvider } from '../context/CustomerContext';

// Шрифты песочницы: заголовки — Red Hat Display, текст — Red Hat Text
// (стеки заданы в tailwind.config.js и styles/globals.css).
export default function App({ Component, pageProps }) {
  return (
    <CustomerProvider>
      <Head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Red+Hat+Display:wght@400;600;700&family=Red+Hat+Text:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </Head>
      <CartProvider>
        <Component {...pageProps} />
      </CartProvider>
    </CustomerProvider>
  );
}
