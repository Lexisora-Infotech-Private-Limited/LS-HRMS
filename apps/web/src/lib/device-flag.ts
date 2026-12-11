/**
 * Choices kept on this device (localStorage), not on the account. For decoration and nudges only: a
 * shared workstation must not carry one person's choice to the next person who signs in, and nothing
 * here is worth a server round trip. Storage can be blocked (private mode, locked-down browser) —
 * then the choice simply lives for the tab.
 *
 * Every open tab stays in step: a change in one tab reaches the others through the `storage` event,
 * which the browser fires in every other same-origin tab when a key changes.
 */
export type DeviceValue<T> = {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
};
export type DeviceFlag = DeviceValue<boolean>;

function deviceValue<T>(key: string, encode: (v: T) => string, decode: (raw: string | null) => T): DeviceValue<T> {
  const read = (): T => {
    try {
      return decode(localStorage.getItem(key));
    } catch {
      return decode(null);
    }
  };
  let value = read();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      // `key === null` is a storage.clear() in another tab.
      if (e.key !== key && e.key !== null) return;
      value = read();
      notify();
    });
  }

  return {
    get: () => value,
    set(next) {
      value = next;
      try {
        localStorage.setItem(key, encode(next));
      } catch {
        /* storage blocked: the choice lasts for this tab only */
      }
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function deviceFlag(key: string, fallback = true): DeviceFlag {
  return deviceValue<boolean>(
    key,
    (v) => (v ? 'on' : 'off'),
    (raw) => (raw === null ? fallback : raw === 'on'),
  );
}

/** One of a fixed set of values. Anything stored that is not in the set reads as the fallback. */
export function deviceChoice<T extends string | number>(key: string, allowed: readonly T[], fallback: T): DeviceValue<T> {
  return deviceValue<T>(
    key,
    (v) => String(v),
    (raw) => allowed.find((a) => String(a) === raw) ?? fallback,
  );
}
