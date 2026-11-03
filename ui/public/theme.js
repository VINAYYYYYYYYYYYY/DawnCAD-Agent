/* Same-origin theme pre-paint script (SPEC §2.1). The CSP forbids inline
 * scripts, so this file is served from the app origin. It reads only the
 * non-secret appearance preferences and never touches a token. */
(function () {
  'use strict';
  var STORAGE_KEY = 'kala-studio.preferences.v1';
  var root = document.documentElement;
  var preference = { theme: 'system', density: 'comfortable', motion: 'system' };
  try {
    var raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system') {
          preference.theme = parsed.theme;
        }
        if (parsed.density === 'compact') {
          preference.density = 'compact';
        }
        if (parsed.motion === 'reduced' || parsed.motion === 'full') {
          preference.motion = parsed.motion;
        }
      }
    }
  } catch (error) {
    /* A blocked storage read keeps the defaults. */
  }
  var systemDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  var theme =
    preference.theme === 'system' ? (systemDark ? 'dark' : 'light') : preference.theme;
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-theme-preference', preference.theme);
  root.setAttribute('data-density', preference.density);
  var systemReduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.setAttribute(
    'data-motion',
    preference.motion === 'reduced' || (preference.motion === 'system' && systemReduced)
      ? 'reduced'
      : 'full',
  );
})();
