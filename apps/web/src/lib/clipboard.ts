/**
 * Copies text to the clipboard, true on success. Falls back to a hidden textarea +
 * document.execCommand('copy') when the async Clipboard API is missing, blocked by a
 * Permissions-Policy, or rejects (e.g. "Document is not focused" in some browsers).
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.focus();
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}
