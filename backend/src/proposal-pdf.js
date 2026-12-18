// PDF из КП: безголовый Chromium печатает тот же HTML документа, что видят в предпросмотре
// и на публичной странице (printHtml ядра, печатные правила ядра — A4). Картинки — data:-URI,
// внешних запросов нет: DNS для процесса закрыт, профиль — одноразовый во временном каталоге.
//
// Chromium для Testing кладётся один раз в ~/.cache/gifts-chromium/ (вне репозитория);
// путь к исполняемому файлу можно задать в CHROME_PATH. Нет Chromium — available: false,
// роут отвечает 503, а страница предлагает сохранение через печать браузером.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RENDER_TIMEOUT_MS = 30000;
// раскладка архива Chromium for Testing: chrome-mac[-arch]/<приложение>.app/Contents/MacOS/<имя>;
// новые сборки называются «Google Chrome for Testing», прежние — «Chromium»
const MAC_APPS = ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium'];
const MAC_DIRS = ['chrome-mac', 'chrome-mac-arm64', 'chrome-mac-x64'];

function chromeCandidates(explicit) {
  const cache = path.join(os.homedir(), '.cache', 'gifts-chromium');
  const inCache = [];
  try {
    for (const dir of fs.readdirSync(cache)) {
      const base = path.join(cache, dir);
      for (const mac of MAC_DIRS) for (const app of MAC_APPS) inCache.push(path.join(base, mac, app));
      inCache.push(path.join(base, 'chrome-linux64', 'chrome'), path.join(base, 'chrome-linux', 'chrome'));
    }
  } catch {
    /* каталога нет — Chromium не скачивали */
  }
  return [
    ...(explicit ? [explicit] : []),
    ...inCache,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function findChrome(explicit) {
  for (const candidate of chromeCandidates(explicit)) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* нет такого файла — следующий кандидат */
    }
  }
  return null;
}

function makeProposalPdf({ chromePath } = {}) {
  const chrome = findChrome(chromePath || process.env.CHROME_PATH);
  return {
    available: Boolean(chrome),
    chrome,
    // HTML → PDF (Buffer). Падение Chromium или таймаут — ошибка с статусом 503.
    async render(html) {
      if (!chrome) throw Object.assign(new Error('PDF-рендер не настроен: не найден Chromium'), { status: 503 });
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gifts-kp-pdf-'));
      const clean = () => fs.rmSync(dir, { recursive: true, force: true });
      try {
        const htmlPath = path.join(dir, 'proposal.html');
        const pdfPath = path.join(dir, 'proposal.pdf');
        fs.writeFileSync(htmlPath, html, 'utf8');
        await new Promise((resolve, reject) => {
          const args = [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-extensions',
            '--disable-background-networking',
            '--host-resolver-rules=MAP * ~NOTFOUND', // документ самодостаточен: сети у печати нет
            `--user-data-dir=${path.join(dir, 'profile')}`,
            '--no-pdf-header-footer',
            `--print-to-pdf=${pdfPath}`,
            '--virtual-time-budget=3000',
            `file://${htmlPath}`,
          ];
          if (typeof process.getuid === 'function' && process.getuid() === 0) args.unshift('--no-sandbox'); // контейнер от root
          const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', (chunk) => { stderr += chunk; });
          const timer = setTimeout(() => child.kill('SIGKILL'), RENDER_TIMEOUT_MS);
          child.on('error', (err) => { clearTimeout(timer); reject(Object.assign(new Error('Chromium не запустился: ' + err.message), { status: 503 })); });
          child.on('exit', (code) => {
            clearTimeout(timer);
            if (code === 0 && fs.existsSync(pdfPath)) return resolve();
            reject(Object.assign(new Error(`Chromium не напечатал PDF (код ${code}): ${stderr.slice(-400)}`), { status: 503 }));
          });
        });
        return fs.readFileSync(pdfPath);
      } finally {
        clean();
      }
    },
  };
}

module.exports = { makeProposalPdf };
