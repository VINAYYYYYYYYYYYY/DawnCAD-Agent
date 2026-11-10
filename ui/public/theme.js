/* Same-origin theme pre-paint script (SPEC §2.1). The CSP forbids inline
 * scripts, so this file is served from the app origin. It reads only the
 * non-secret appearance preferences and never touches a token. */
(function () {
  'use strict';
  var STORAGE_KEY = 'dawn-cad-studio.preferences.v1';
  var root = document.documentElement;
  var preference = {
    theme: 'system',
    density: 'comfortable',
    motion: 'system',
    chatTextSize: 'default',
    chatAnimations: true,
    generationAnimations: true,
  };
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
        if (
          parsed.chatTextSize === 'small' ||
          parsed.chatTextSize === 'default' ||
          parsed.chatTextSize === 'large'
        ) {
          preference.chatTextSize = parsed.chatTextSize;
        }
        if (typeof parsed.chatAnimations === 'boolean') {
          preference.chatAnimations = parsed.chatAnimations;
        }
        if (typeof parsed.generationAnimations === 'boolean') {
          preference.generationAnimations = parsed.generationAnimations;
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
  root.setAttribute('data-chat-size', preference.chatTextSize);
  root.setAttribute('data-chat-animations', preference.chatAnimations ? 'on' : 'off');
  root.setAttribute('data-generation-animations', preference.generationAnimations ? 'on' : 'off');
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
