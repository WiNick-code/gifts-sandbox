// «Мои макеты» кабинета — библиотека клиента: какие макеты для каких технологий он
// сохраняет, чтобы брать их в корзину. Сам модуль здесь не хранит файлы: объекты макетов
// лежат во внешнем модуле проверки (layout-service, Git-метод: layoutId = SHA-256
// содержимого), а кабинет хранит только ссылки «клиент → макет → пресет техтребований».
//
// Сохранить можно только макет, прошедший проверку по этому пресету (решает модуль —
// роут проверяет перед записью). Сохранённый макет неизменяем: удалить ссылку можно,
// изменить нельзя — «изменённый» файл это другой объект с другим хешем.
//
// Хранение файловое (backend/library.json, gitignored); переезд в PostgreSQL — этап 1.

const fs = require('fs');
const path = require('path');

const httpError = (status, message) => Object.assign(new Error(message), { status });

function makeLayoutLibrary({ root }) {
  const libraryPath = path.join(root, 'backend', 'library.json');
  fs.mkdirSync(path.dirname(libraryPath), { recursive: true });
  let library = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(libraryPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) library = parsed;
  } catch {
    /* файла нет или он битый — начинаем с пустой библиотеки */
  }
  const save = () => fs.writeFileSync(libraryPath, JSON.stringify(library, null, 2));

  const itemsOf = (customerId) => (Array.isArray(library[customerId]) ? library[customerId] : []);

  return {
    list(customerId) {
      // записи прежнего формата (techId вместо presetId, файлы — в старом хранилище бэкенда) не показываем
      return itemsOf(customerId)
        .filter((i) => i && i.layoutId && i.presetId)
        .map(({ layoutId, presetId, presetName, fileName, savedAt }) => ({
          layoutId, presetId, presetName, fileName, savedAt,
        }));
    },

    add(customerId, { layoutId, presetId, presetName, fileName }) {
      const items = library[customerId] ?? (library[customerId] = []);
      const existing = items.find((i) => i.layoutId === layoutId && i.presetId === presetId);
      if (!existing) {
        items.push({ layoutId, presetId, presetName, fileName, savedAt: new Date().toISOString() });
        save();
      }
      return existing ?? items[items.length - 1];
    },

    remove(customerId, layoutId, presetId) {
      const items = itemsOf(customerId);
      const idx = items.findIndex((i) => i.layoutId === layoutId && i.presetId === presetId);
      if (idx < 0) throw httpError(404, 'Макет не найден в кабинете');
      items.splice(idx, 1);
      save();
      // Объект в модуле не трогаем: на него могут ссылаться заказы и открытые корзины.
    },
  };
}

module.exports = { makeLayoutLibrary };
