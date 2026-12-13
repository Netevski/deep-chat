/* Тема применяется до первой отрисовки, чтобы не было вспышки;
   цвета статус-бара повторяем здесь, иначе до загрузки модуля он тёмный всегда.
   Обычный (не module) скрипт в <head>: выполняется сразу при разборе. */
try {
  var st = JSON.parse(localStorage.getItem('dc.settings.v1') || '{}');
  if (st && st.theme) document.documentElement.dataset.theme = st.theme;
  var COLORS = { dark: '#0b0d14', oled: '#000000', light: '#f2f5fb', sepia: '#f6ebd4', midnight: '#060a18', forest: '#06120c', crimson: '#15070b' };
  var th = (st && st.theme) || document.documentElement.dataset.theme || 'dark';
  var tc = document.querySelector('meta[name="theme-color"]');
  if (tc && COLORS[th]) tc.setAttribute('content', COLORS[th]);
  var sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (sb) sb.setAttribute('content', (th === 'light' || th === 'sepia') ? 'default' : 'black-translucent');
} catch (e) {}
