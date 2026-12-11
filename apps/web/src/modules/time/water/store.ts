/**
 * The little state the water reminder keeps between page loads and shares between tabs: when the
 * next reminder is due, and which tab currently owns showing it.
 *
 * localStorage is the right home for both. It survives a refresh, which is what keeps the schedule
 * steady across navigation and reloads, and every tab of the origin reads the same values, which is
 * what lets tabs agree on one owner without a server. If storage is blocked (private mode, a locked
 * down browser) each tab keeps its own copy in memory and behaves as though it were the only tab —
 * the right way for a nudge to degrade.
 */
export type KeyStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
};

export function memoryKeyStore(): KeyStore {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
}

export function localKeyStore(): KeyStore {
  const mem = memoryKeyStore();
  try {
    localStorage.setItem('lx.probe', '1');
    localStorage.removeItem('lx.probe');
  } catch {
    return mem;
  }
  return {
    get(k) {
      try {
        return localStorage.getItem(k);
      } catch {
        return mem.get(k);
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch {
        mem.set(k, v);
      }
    },
    remove(k) {
      try {
        localStorage.removeItem(k);
      } catch {
        mem.remove(k);
      }
    },
  };
}
