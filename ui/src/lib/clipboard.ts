/**
 * Copy reported text without requiring a clipboard permission.
 *
 * The desktop shell denies every permission request (including
 * `clipboard-sanitized-write`), so `navigator.clipboard.writeText` can reject
 * even in a secure loopback context. The fallback selects a temporary
 * textarea and uses the renderer's own copy command, which needs no
 * permission and never leaves the window.
 */
export async function copyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the local selection path.
    }
  }
  if (typeof document === 'undefined') throw new Error('the clipboard is not available');
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', 'true');
  area.setAttribute('aria-hidden', 'true');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
    if (!copied) throw new Error('the clipboard is not available');
  } finally {
    area.remove();
  }
}
