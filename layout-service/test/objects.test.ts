// Хранилище объектов макетов (Git-метод): содержимое адресует файл, повторная запись того
// же содержимого не меняет объект, прерванная запись не оставляет под именем объекта
// недописанный файл.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore, layoutIdOf } from '../src/objects.ts';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-layout-objects-'));
  return { dir, objects: createObjectStore(dir) };
}

test('объект: запись, чтение байт-в-байт, дедупликация того же содержимого', async () => {
  const { dir, objects } = makeStore();
  await objects.init();
  const bytes = new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF\n'));
  const id = layoutIdOf(bytes);
  assert.equal(await objects.has(id), false);
  assert.equal(await objects.put(id, bytes), true, 'первая запись');
  assert.equal(await objects.put(id, bytes), false, 'тот же объект уже есть');
  assert.deepEqual(Buffer.from(await objects.get(id)), Buffer.from(bytes));
  assert.equal(await objects.has(id), true);
  assert.deepEqual(readdirSync(dir), [`${id}.pdf`], 'в хранилище один файл, без остатков');
});

test('объект: параллельная запись одного содержимого оставляет целый файл', async () => {
  const { dir, objects } = makeStore();
  await objects.init();
  const bytes = new Uint8Array(256 * 1024).map((_, i) => i % 251);
  const id = layoutIdOf(bytes);
  const results = await Promise.all([objects.put(id, bytes), objects.put(id, bytes), objects.put(id, bytes)]);
  assert.deepEqual(results, [true, true, true]);
  assert.deepEqual(Buffer.from(await objects.get(id)), Buffer.from(bytes));
  assert.deepEqual(readdirSync(dir), [`${id}.pdf`], 'временных файлов не осталось');
});

test('объект: остаток прерванной записи не считается макетом и не мешает записи', async () => {
  const { dir, objects } = makeStore();
  await objects.init();
  const bytes = new Uint8Array(Buffer.from('%PDF-1.4\nполный файл\n%%EOF\n'));
  const id = layoutIdOf(bytes);
  // так выглядит запись, оборванная посередине: временный файл с началом содержимого
  writeFileSync(join(dir, `${id}.pdf.4242.abcdef.tmp`), bytes.subarray(0, 8));
  assert.equal(await objects.has(id), false, 'недописанный остаток — не объект');
  await assert.rejects(objects.get(id), { status: 404 });
  assert.equal(await objects.put(id, bytes), true);
  assert.deepEqual(Buffer.from(await objects.get(id)), Buffer.from(bytes), 'объект записан целиком');
  assert.equal(readdirSync(dir).includes(`${id}.pdf`), true);
});

test('объект: неудачная запись не выдаёт себя за успех и не оставляет остатков', async () => {
  const { dir, objects } = makeStore();
  await objects.init();
  const bytes = new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF\n'));
  const id = layoutIdOf(bytes);
  // неисправность хранилища: по имени объекта нельзя создать файл (там каталог)
  mkdirSync(join(dir, `${id}.pdf`));
  await assert.rejects(objects.put(id, bytes));
  assert.equal(await objects.has(id), false);
  assert.deepEqual(readdirSync(dir), [`${id}.pdf`], 'времененный файл убран');
  assert.equal(readdirSync(join(dir, `${id}.pdf`)).length, 0, 'каталог не затронут');
});

test('объект: идентификатор вне 64 hex-символов в путь не подставляется', async () => {
  const { dir, objects } = makeStore();
  await objects.init();
  for (const bad of ['../etc/passwd', '', 'ABC', 'z'.repeat(64)]) {
    await assert.rejects(objects.put(bad, new Uint8Array(1)), { status: 400 });
    await assert.rejects(objects.get(bad), { status: 400 });
  }
  assert.deepEqual(readdirSync(dir), []);
});
