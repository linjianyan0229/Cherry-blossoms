// Runs before styles and the application to restore the theme on the first paint.
(() => {
  let preference = 'system';
  try {
    const stored = localStorage.getItem('onebot-console.theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') preference = stored;
  } catch { /* A blocked storage must not prevent loading the login page. */ }
  let systemDark = false;
  try { systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch { /* Use light when unavailable. */ }
  const theme = preference === 'system' ? systemDark ? 'dark' : 'light' : preference;
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');
})();
