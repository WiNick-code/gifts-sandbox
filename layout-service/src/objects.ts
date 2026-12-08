// Хранилище объектов макетов — Git-метод. Объект — файл, имя которого равно SHA-256
// содержимого; layoutId — тот же хеш. Повторная загрузка того же файла даёт тот же id
// и не создаёт второй копии. Изменить объект нельзя в принципе: «изменённый» файл —
// это другой объект. Удаления нет: файлы живут, пока на них ссылается хоть один заказ.

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const HEX64 = /^[0-9a-f]{64}$/;

export function layoutIdOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// Каталог задаётся переменной LAYOUT_OBJECTS_DIR. Валидация id — защита от traversal:
// в путь подставляется только 64 hex-символа.
export function createObjectStore(dir: string) {
  const pathOf = (layoutId: string): string => {
    if (!HEX64.test(layoutId)) throw Object.assign(new Error('Некорректный идентификатор макета'), { status: 400 });
    return join(dir, `${layoutId}.pdf`);
  };
  const exists = async (file: string): Promise<boolean> => {
    try {
      return (await stat(file)).isFile();
    } catch {
      return false;
    }
  };
  return {
    async init(): Promise<void> {
      await mkdir(dir, { recursive: true });
    },
    // true — файл записан; false — такой объект уже был (дедупликация).
    async put(layoutId: string, bytes: Uint8Array): Promise<boolean> {
      const file = pathOf(layoutId);
      if (await exists(file)) return false; // объект уже есть — содержимое известно из хеша
      // Сначала — временный файл, затем перенос на место одним движением (rename в пределах
      // каталога атомарен): прерванная запись не оставит под именем объекта недописанный файл.
      // Имя временного файла с именем объекта не совпадает, поэтому остаток после сбоя никто
      // не примет за макет.
      const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, bytes, { flag: 'wx' });
        await rename(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {}); // недописанный остаток не остаётся в хранилище
        if (!(await exists(file))) throw e; // иначе параллельная запись успела первой — объект на месте
      }
      return true;
    },
    async get(layoutId: string): Promise<Uint8Array> {
      const file = pathOf(layoutId);
      try {
        return new Uint8Array(await readFile(file));
      } catch {
        throw Object.assign(new Error('Файл макета отсутствует в хранилище'), { status: 404 });
      }
    },
    async has(layoutId: string): Promise<boolean> {
      return exists(pathOf(layoutId));
    },
  };
}
