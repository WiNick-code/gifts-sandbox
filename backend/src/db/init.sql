CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(32) UNIQUE, -- артикул движка коммерческих условий (P-001..P-040); NULL только у legacy
  name VARCHAR(255) NOT NULL,
  description TEXT,
  category VARCHAR(100) NOT NULL,
  brand VARCHAR(100),
  price DECIMAL(10, 2) NOT NULL, -- прайсовая цена (listPrice движка), руб.
  cost DECIMAL(10, 2), -- себестоимость для ограничителей маржи, руб.
  image_url VARCHAR(500),
  in_stock BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_products_category ON products(category);
CREATE INDEX idx_products_brand ON products(brand);
CREATE INDEX idx_products_sku ON products(sku);

-- Клиенты B2B: сегмент задаёт адресность акций, payment — условия оплаты при запуске заказа.
CREATE TABLE customers (
  id VARCHAR(16) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  segment VARCHAR(50) NOT NULL,
  payment_type VARCHAR(20) NOT NULL, -- prepay | deferral | deferral_limit
  payment_days INT,
  payment_limit DECIMAL(12, 2)
);

INSERT INTO customers (id, name, segment, payment_type, payment_days, payment_limit) VALUES
('C-100', 'ООО «Альянс Трейд» (вымышл.)', 'reseller', 'prepay', NULL, NULL),
('C-101', 'ИП Соколова (вымышл.)', 'corporate', 'deferral', 14, NULL),
('C-102', 'АО «Медиа Групп» (вымышл.)', 'agency', 'deferral_limit', 30, 800000.00);

-- Ручное вкл/выкл акций: тот же слой состояния, что у админки песочницы.
-- Условия акции при этом не меняются — меняется только участие в расчёте.
CREATE TABLE promo_state (
  promo_id VARCHAR(64) PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO products (name, description, category, brand, price, cost, image_url, sku) VALUES
('Ежедневник кожаный', 'Классический ежедневник', 'Ежедневники', 'Moleskine', 2500.00, 1625.00, '/images/diary1.jpg', 'P-001'),
('Термокружка 500мл', 'Вакуумная термокружка', 'Посуда', 'Stanley', 1800.00, 1170.00, '/images/thermo1.jpg', 'P-002'),
('Флешка USB 64GB', 'Быстрая флешка USB 3.0', 'Электроника', 'SanDisk', 1200.00, 780.00, '/images/flash1.jpg', 'P-003'),
('Ручка шариковая', 'Металлическая ручка', 'Ручки', 'Parker', 800.00, 520.00, '/images/pen1.jpg', 'P-004'),
('Зонт автомат', 'Складной зонт', 'Зонты', 'Doppler', 1500.00, 975.00, '/images/umbrella1.jpg', 'P-005'),
('Рюкзак городской', 'Рюкзак для ноутбука', 'Сумки', 'Samsonite', 3500.00, 2275.00, '/images/backpack1.jpg', 'P-006'),
('Пауэрбанк 10000mAh', 'Портативный аккумулятор', 'Электроника', 'Xiaomi', 2200.00, 1430.00, '/images/powerbank1.jpg', 'P-007'),
('Набор для пикника', 'Компактный набор посуды', 'Отдых', 'Naturehike', 2800.00, 1820.00, '/images/picnic1.jpg', 'P-008'),
('Плед флисовый', 'Мягкий плед', 'Дом', 'Togas', 1900.00, 1235.00, '/images/blanket1.jpg', 'P-009'),
('Часы настенные', 'Дизайнерские часы', 'Дом', 'Seiko', 4500.00, 2925.00, '/images/clock1.jpg', 'P-010'),
('Кружка керамическая', 'Кружка с логотипом', 'Посуда', 'Pasabahce', 350.00, 227.50, '/images/mug1.jpg', 'P-011'),
('Блокнот А5', 'Блокнот в твердой обложке', 'Ежедневники', 'Authors', 600.00, 390.00, '/images/notebook1.jpg', 'P-012'),
('Мультитул', 'Компактный мультитул', 'Отдых', 'Leatherman', 5500.00, 3575.00, '/images/multitool1.jpg', 'P-013'),
('Термос 1л', 'Термос с широким горлом', 'Посуда', 'Thermos', 2400.00, 1560.00, '/images/thermos1.jpg', 'P-014'),
('Колонка Bluetooth', 'Портативная колонка', 'Электроника', 'JBL', 3800.00, 2470.00, '/images/speaker1.jpg', 'P-015'),
('Кошелек кожаный', 'Мужской кошелек', 'Личные аксессуары', 'Brics', 2900.00, 1885.00, '/images/wallet1.jpg', 'P-016'),
('Визитница', 'Металлическая визитница', 'Личные аксессуары', 'Parker', 1200.00, 780.00, '/images/cardholder1.jpg', 'P-017'),
('Спортивная бутылка', 'Бутылка для воды', 'Спорт', 'Stanley', 900.00, 585.00, '/images/bottle1.jpg', 'P-018'),
('Фонарик LED', 'Мощный фонарик', 'Отдых', 'Fenix', 2600.00, 1690.00, '/images/flashlight1.jpg', 'P-019'),
('Ланчбокс', 'Контейнер для еды', 'Посуда', 'Monbento', 1800.00, 1170.00, '/images/lunchbox1.jpg', 'P-020'),
('Зажигалка', 'Бензиновая зажигалка', 'Личные аксессуары', 'Zippo', 2200.00, 1430.00, '/images/lighter1.jpg', 'P-021'),
('Бокалы для вина', 'Набор из 6 бокалов', 'Посуда', 'Pasabahce', 2400.00, 1560.00, '/images/glasses1.jpg', 'P-022'),
('Свеча ароматическая', 'Соевая свеча', 'Дом', 'Yankee Candle', 1500.00, 975.00, '/images/candle1.jpg', 'P-023'),
('Полотенце банное', 'Махровое полотенце', 'Дом', 'Togas', 1200.00, 780.00, '/images/towel1.jpg', 'P-024'),
('Чемодан', 'Чемодан на колесах', 'Сумки', 'Delsey', 8500.00, 5525.00, '/images/suitcase1.jpg', 'P-025'),
('Кепка', 'Бейсболка с вышивкой', 'Одежда', 'Sols', 500.00, 325.00, '/images/cap1.jpg', 'P-026'),
('Футболка', 'Хлопковая футболка', 'Одежда', 'James Harvest', 800.00, 520.00, '/images/tshirt1.jpg', 'P-027'),
('Худи', 'Теплое худи', 'Одежда', 'Sols', 1800.00, 1170.00, '/images/hoodie1.jpg', 'P-028'),
('Кубок награды', 'Хрустальный кубок', 'Награды', 'Trophy Store', 3500.00, 2275.00, '/images/trophy1.jpg', 'P-029'),
('Медаль', 'Металлическая медаль', 'Награды', 'Trophy Store', 800.00, 520.00, '/images/medal1.jpg', 'P-030'),
('Бейдж', 'Металлический бейдж', 'Корпоративные подарки', 'Colop', 300.00, 195.00, '/images/badge1.jpg', 'P-031'),
('Брелок', 'Кожаный брелок', 'Корпоративные подарки', 'Leatherman', 600.00, 390.00, '/images/keychain1.jpg', 'P-032'),
('Антистресс', 'Мягкий антистресс', 'Корпоративные подарки', 'Huzzle', 250.00, 162.50, '/images/antistress1.jpg', 'P-033'),
('Набор для сыра', 'Комплект ножей', 'Вкусные подарки', 'Vacu Vin', 2800.00, 1820.00, '/images/cheese1.jpg', 'P-034'),
('Винный набор', 'Штопор и пробка', 'Вкусные подарки', 'Vacu Vin', 1800.00, 1170.00, '/images/wine1.jpg', 'P-035'),
('Чайный набор', 'Набор чая', 'Вкусные подарки', 'Richard', 1200.00, 780.00, '/images/tea1.jpg', 'P-036'),
('Кофейный набор', 'Набор кофе', 'Вкусные подарки', 'Lavazza', 1500.00, 975.00, '/images/coffee1.jpg', 'P-037'),
('Шоколад', 'Подарочная коробка', 'Вкусные подарки', 'Lindt', 900.00, 585.00, '/images/chocolate1.jpg', 'P-038'),
('Мед', 'Набор меда', 'Вкусные подарки', 'Bashkir honey', 1400.00, 910.00, '/images/honey1.jpg', 'P-039'),
('Варенье', 'Набор варенья', 'Вкусные подарки', 'Istok', 1100.00, 715.00, '/images/jam1.jpg', 'P-040');

-- Технические требования к макетам нанесения: справочник как пресеты механик —
-- редактируется в БД (админка — следующий этап). Данные автосевятся бэкендом из
-- seed/layout-specs.json при первом старте (строки отсутствуют), поэтому дубли
-- здесь не нужны; ключ 'common' хранит общую часть ТТ.
CREATE TABLE layout_specs (
  tech_id VARCHAR(64) PRIMARY KEY,
  spec JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
