// Applies the saved light/dark theme before the page is drawn (no white flash).
(function () {
  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) { /* ignore */ }
  var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}());
