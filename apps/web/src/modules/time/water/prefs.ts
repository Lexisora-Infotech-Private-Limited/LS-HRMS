import { useSyncExternalStore } from 'react';
import { deviceChoice, deviceFlag, type DeviceValue } from '@/lib/device-flag';

/**
 * The water reminder's settings, all kept on this device (see lib/device-flag for why). The keys
 * that predate this file (`lx.waterReminder`) are unchanged, so an existing on/off choice carries
 * over.
 */
const enabled = deviceFlag('lx.waterReminder');
/** Off: the reminder still comes, as the speech bubble alone — no character walking across. */
const character = deviceFlag('lx.water.character');
/** Off by default: a sound arriving unasked in an open office is a bigger interruption than the nudge. */
const sound = deviceFlag('lx.water.sound', false);

export const INTERVAL_CHOICES = [15, 30, 45, 60, 90] as const;
export type IntervalMinutes = (typeof INTERVAL_CHOICES)[number];
const interval = deviceChoice<IntervalMinutes>('lx.water.interval', INTERVAL_CHOICES, 30);

/** How long "Remind me later" puts it off. */
export const SNOOZE_MS = 10 * 60_000;

function useValue<T>(v: DeviceValue<T>, server: T): T {
  return useSyncExternalStore(v.subscribe, v.get, () => server);
}

export const setWaterReminder = enabled.set;
export const setWaterCharacter = character.set;
export const setWaterSound = sound.set;
export const setWaterInterval = interval.set;

export const useWaterReminder = (): boolean => useValue(enabled, true);
export const useWaterCharacter = (): boolean => useValue(character, true);
export const useWaterSound = (): boolean => useValue(sound, false);
export const useWaterInterval = (): IntervalMinutes => useValue(interval, 30);

/** The OS-level "reduce motion" setting, live: switching it mid-session takes effect at once. */
const RM_QUERY = '(prefers-reduced-motion: reduce)';
function subscribeRM(l: () => void): () => void {
  const mq = window.matchMedia(RM_QUERY);
  mq.addEventListener('change', l);
  return () => mq.removeEventListener('change', l);
}
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeRM, () => window.matchMedia(RM_QUERY).matches, () => false);
}
