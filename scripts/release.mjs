/**
 * Релизный скрипт: поднимает версию в трёх местах разом,
 * чтобы они не расходились вручную.
 *
 *   node scripts/release.mjs          → patch (1.25.1 → 1.25.2)
 *   node scripts/release.mjs minor    → 1.25.1 → 1.26.0
 *   node scripts/release.mjs major    → 1.25.1 → 2.0.0
 *   npm run release -- minor
 *
 * Что меняется:
 *   1. package.json          "version"
 *   2. js/app.js             const APP_VERSION = '…'
 *   3. sw.js                 кэш deepchat-vNN (номер +1 при любом бампе)
 *   4. index.html            fallback-версия #appVersion в подвале настроек
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bump = (process.argv[2] || 'patch').toLowerCase();
if (!['patch', 'minor', 'major'].includes(bump)) {
  console.error(`Непонятный тип бампа: ${bump}. Нужно patch | minor | major.`);
  process.exit(1);
}

function read(rel) {
  // BOM в package.json ломает JSON.parse — срезаем на чтении
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/^\uFEFF/, '');
}
function write(rel, text) {
  fs.writeFileSync(path.join(ROOT, rel), text);
}

/* 1. package.json */
const pkgRel = 'package.json';
const pkg = JSON.parse(read(pkgRel));
const parts = String(pkg.version).split('.').map(Number);
if (parts.length !== 3 || parts.some(Number.isNaN)) {
  console.error(`Неверная версия в package.json: ${pkg.version}`);
  process.exit(1);
}
if (bump === 'major') { parts[0]++; parts[1] = 0; parts[2] = 0; }
else if (bump === 'minor') { parts[1]++; parts[2] = 0; }
else { parts[2]++; }
const newVersion = parts.join('.');

/* Предварительная проверка всех паттернов ДО первой записи:
   иначе провал на шаге 3 оставит рассинхрон между файлами */
const preChecks = [
  ['js/app.js', /const APP_VERSION = '[^']+';/],
  ['sw.js', /deepchat-v(\d+)/],
  ['index.html', /id="appVersion">v[^<]+</],
];
for (const [rel2, re2] of preChecks) {
  if (!re2.test(read(rel2))) {
    console.error(`Не найден паттерн версии в ${rel2} — бамп отменён, файлы не тронуты.`);
    process.exit(1);
  }
}

pkg.version = newVersion;
write(pkgRel, JSON.stringify(pkg, null, 2) + '\n');

/* 2. APP_VERSION в js/app.js */
const appRel = 'js/app.js';
const appText = read(appRel);
const appRe = /const APP_VERSION = '[^']+';/;
if (!appRe.test(appText)) { console.error(`APP_VERSION не найден в ${appRel}`); process.exit(1); }
write(appRel, appText.replace(appRe, `const APP_VERSION = '${newVersion}';`));

/* 3. Кэш Service Worker в sw.js */
const swRel = 'sw.js';
const swText = read(swRel);
const swRe = /deepchat-v(\d+)/;
const m = swText.match(swRe);
if (!m) { console.error(`Имя кэша deepchat-vNN не найдено в ${swRel}`); process.exit(1); }
const newCache = `deepchat-v${Number(m[1]) + 1}`;
write(swRel, swText.replace(swRe, newCache));

/* 4. Fallback-версия в index.html (видна до загрузки модуля) */
const htmlRel = 'index.html';
const htmlText = read(htmlRel);
const htmlRe = /id="appVersion">v[^<]+</;
if (!htmlRe.test(htmlText)) { console.error(`#appVersion не найден в ${htmlRel}`); process.exit(1); }
write(htmlRel, htmlText.replace(htmlRe, `id="appVersion">v${newVersion}<`));

console.log(`Версия: ${newVersion} (${bump}), кэш SW: ${newCache}`);
console.log('Не забудьте: git commit + описать изменения в README/коммите.');
