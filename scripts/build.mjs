/**
 * Продакшн-сборка в dist/: минификация JS/CSS (esbuild transform, без бандлинга —
 * структура файлов и список ассетов SW остаются как в исходниках), остальные
 * статические файлы копируются как есть. Локальная разработка и `node server.js`
 * продолжают работать от исходников в корне — dist нужен только для Pages-деплоя
 * через GitHub Actions (.github/workflows/pages.yml).
 *
 *   pnpm run build        → собрать dist/
 *   node dist/server.js   → локально проверить именно собранное приложение
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

function minifyJs(src, rel) {
  const { code } = transformSync(fs.readFileSync(src, 'utf8'), { loader: 'js', minify: true, target: 'es2022', sourcefile: rel });
  return code;
}
function minifyCss(src, rel) {
  const { code } = transformSync(fs.readFileSync(src, 'utf8'), { loader: 'css', minify: true, sourcefile: rel });
  return code;
}
function writeOut(rel, content) {
  const dest = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}
function copyFile(rel) {
  const dest = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, rel), dest);
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// JS целиком (включая SW и локальный сервер — им тоже не вредит минификация)
for (const rel of [...fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js')).map((f) => 'js/' + f), 'sw.js', 'server.js']) {
  writeOut(rel, minifyJs(path.join(ROOT, rel), rel));
}
writeOut('css/styles.css', minifyCss(path.join(ROOT, 'css/styles.css'), 'css/styles.css'));

// Статика как есть
for (const rel of ['index.html', 'manifest.webmanifest', '.nojekyll']) copyFile(rel);
for (const f of fs.readdirSync(path.join(ROOT, 'icons'))) copyFile('icons/' + f);

console.log('dist собран: ' + DIST);
