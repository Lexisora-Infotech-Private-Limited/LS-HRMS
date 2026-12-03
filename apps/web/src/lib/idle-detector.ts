import { useEffect, useState } from 'react';

/**
 * System-wide idle detection (the browser's IdleDetector, not in lib.dom yet). Used by the
 * attendance idle watcher and by presence (Away). Chrome / Edge only, on https or localhost,
 * after the user allows it.
 */
export type IdleDetectorLike = EventTarget & {
  userState: 'active' | 'idle' | null;
  screenState: 'locked' | 'unlocked' | null;
  start(o: { threshold: number; signal?: AbortSignal }): Promise<void>;
};
type IdleDetectorApi = { new (): IdleDetectorLike; requestPermission(): Promise<PermissionState> };
export const Detector = (globalThis as { IdleDetector?: IdleDetectorApi }).IdleDetector;

/** Ask for system-wide idle detection. Needs a click to show the prompt; a no-op where unsupported. */
export function requestIdlePermission() {
  try {
    void Detector?.requestPermission().catch(() => undefined);
  } catch {
    /* not supported */
  }
}

/** Whether system-wide idle detection was allowed. */
export function useDetectorGranted(): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    if (!Detector || !navigator.permissions) return;
    let live = true;
    let status: PermissionStatus | null = null;
    const update = () => live && setGranted(status?.state === 'granted');
    navigator.permissions
      .query({ name: 'idle-detection' as PermissionName })
      .then((s) => {
        status = s;
        update();
        s.addEventListener('change', update);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      status?.removeEventListener('change', update);
    };
  }, []);
  return granted;
}
