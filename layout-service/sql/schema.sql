-- Схема внешнего модуля проверки макетов: собственная схема layout_module, чтобы модуль
-- жил в той же базе PostgreSQL, что и сайт, не пересекаясь с его таблицами (или в своей
-- базе — тогда схема всё равно называется layout_module). Сервис выполняет эту схему
-- при старте (идемпотентно); здесь же — для DBA и для просмотра.
--
-- Пресеты — данные: каждая правка создаёт новую неизменную версию, заказы и проверки
-- ссылаются на версию. Откатить пресет — значит выпустить новую версию со старым содержимым.

CREATE SCHEMA IF NOT EXISTS layout_module;
SET search_path TO layout_module;

CREATE TABLE IF NOT EXISTS presets (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS preset_versions (
  preset_id   TEXT NOT NULL REFERENCES presets (id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  document    JSONB NOT NULL,          -- полный снимок пресета: название, группа, параметры со значениями
  fingerprint TEXT NOT NULL,           -- отпечаток параметров
  author      TEXT,
  comment     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (preset_id, version)
);

-- Объекты макетов — Git-метод: id = SHA-256 содержимого, байты лежат в хранилище
-- (LAYOUT_OBJECTS_DIR), здесь — метаданные. Изменение объекта невозможно в принципе.
CREATE TABLE IF NOT EXISTS objects (
  layout_id   TEXT PRIMARY KEY,
  file_name   TEXT NOT NULL,
  size        INTEGER NOT NULL,
  uploaded_by TEXT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Проверки: кеш по паре (содержимое макета, версия пресета). Тот же макет и та же
-- версия пресета всегда дают тот же отчёт; правка пресета = новая версия = новая проверка.
CREATE TABLE IF NOT EXISTS checks (
  layout_id          TEXT NOT NULL REFERENCES objects (layout_id) ON DELETE CASCADE,
  preset_id          TEXT NOT NULL REFERENCES presets (id),
  preset_version     INTEGER NOT NULL,
  preset_fingerprint TEXT NOT NULL,
  preset_name        TEXT NOT NULL,
  ok                 BOOLEAN NOT NULL,
  issues             JSONB NOT NULL,
  facts              JSONB NOT NULL,
  checked_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (layout_id, preset_id, preset_version)
);

-- Сценарии корзин: состояние автомата (строки, макеты, решения, разрешение на оформление).
CREATE TABLE IF NOT EXISTS scenarios (
  id          TEXT PRIMARY KEY,
  cart_id     TEXT NOT NULL,
  customer_id TEXT,
  status      TEXT NOT NULL CHECK (status IN ('open', 'completed')),
  state       JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scenarios_cart ON scenarios (cart_id, status);
CREATE INDEX IF NOT EXISTS scenarios_customer ON scenarios (customer_id);

-- Настройки модуля: условия доработки макета (версия, текст, отпечаток) и прочее.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
