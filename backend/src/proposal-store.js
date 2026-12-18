// Кабинет КП без PostgreSQL: состояние целиком (предложения, версии, ссылки, сессии доступа,
// события просмотров, уведомления) — один JSON. Ядро меняет состояние без мутаций: store
// заменяет состояние и пишет файл целиком; запись атомарная (временный файл + rename),
// чтобы падение не оставило половину данных. Загруженные картинки лежат внутри снимков
// (data:-URI): итог самодостаточен и не зависит от файлов по адресам.

const fs = require('fs');
const path = require('path');

function makeProposalStore({ root, core }) {
  const file = path.join(root, 'backend', 'proposals.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let state = core.emptyCabinet();
  try {
    state = core.loadCabinet(JSON.parse(fs.readFileSync(file, 'utf8'))) ?? state;
  } catch {
    /* файла нет или он чужой версии — начинаем с пустого кабинета */
  }
  const save = () => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  };

  return {
    get: () => state,
    // fn(state) → новое состояние; то же состояние — ничего не пишем
    update(fn) {
      const next = fn(state);
      if (next !== state) {
        state = next;
        save();
      }
      return state;
    },
  };
}

module.exports = { makeProposalStore };
