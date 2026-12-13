/* file:// — модули и service worker не работают, подсказываем что делать.
   Обычный скрипт в конце <body>: элементы выше уже разобраны. */
if (location.protocol === 'file:') {
  document.getElementById('fileWarn').hidden = false;
  document.getElementById('app').style.display = 'none';
}
