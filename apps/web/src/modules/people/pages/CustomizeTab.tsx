import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { setPunchReactions, usePunchReactions } from '@/modules/time/punch-mood';
import {
  INTERVAL_CHOICES,
  previewWaterReminder,
  setWaterCharacter,
  setWaterInterval,
  setWaterReminder,
  setWaterSound,
  useReducedMotion,
  useWaterCharacter,
  useWaterInterval,
  useWaterReminder,
  useWaterSound,
} from '@/modules/time/water';

/**
 * "Customize" — this person's own display preferences, shown only on their own profile
 * (profile.service tabsFor: `customize` is pushed for rel.self alone).
 *
 * Every setting here is kept on the device, not the account (see lib/device-flag): these are
 * decoration and nudges, and a shared workstation must not carry one person's choice to the next.
 * That is stated on the page so the choice is not a surprise on another machine.
 */
type Row = {
  key: string;
  icon: IconName;
  tone: string;
  title: string;
  body: string;
  on: boolean;
  set: (next: boolean) => void;
  /** Finer settings under the row; dimmed while the row is switched off. */
  extra?: ReactNode;
  /** Shows the thing straight away, so the setting can be judged without waiting for it. */
  preview?: { label: string; run: () => void };
};

export function CustomizeTab() {
  const reactions = usePunchReactions();
  const water = useWaterReminder();
  const minutes = useWaterInterval();

  const rows: Row[] = [
    {
      key: 'reactions',
      icon: 'sparkle',
      tone: 'violet',
      title: 'Punch reactions',
      body: 'An emoji on the Today card reacting to how you arrived — delighted when you are early, sad once you are late, cross when the late costs you half a day.',
      on: reactions,
      set: setPunchReactions,
    },
    {
      key: 'water',
      icon: 'coffee',
      tone: 'blue',
      title: 'Water reminder',
      body: `Every ${minutes} minutes of punched-in time a companion walks onto the screen, waves, has a drink and reminds you to do the same. It pauses on a break, stops when you punch out, and never blocks the page.`,
      on: water,
      set: setWaterReminder,
      extra: <WaterSettings />,
      preview: { label: 'Show it now', run: previewWaterReminder },
    },
  ];

  return (
    <div className="cz">
      <p className="cz-note">
        <Icon name="laptop" size={14} />
        These are saved on this device, so they do not follow you to another computer or browser.
      </p>
      <div className="cz-rows">
        {rows.map((r) => (
          <section key={r.key} className={`cz-row t-${r.tone}`}>
            <span className="cz-ic" aria-hidden="true"><Icon name={r.icon} size={18} /></span>
            <div className="cz-text">
              <h4>{r.title}</h4>
              <p>{r.body}</p>
              {r.extra && (
                <div className="cz-sub" aria-disabled={!r.on}>
                  {r.extra}
                </div>
              )}
              {r.preview && (
                <button type="button" className="cz-try" disabled={!r.on} onClick={r.preview.run}>
                  <Icon name="play" size={13} />
                  {r.preview.label}
                </button>
              )}
            </div>
            <Switch label={r.title} on={r.on} set={r.set} />
          </section>
        ))}
      </div>
    </div>
  );
}

function WaterSettings() {
  const off = !useWaterReminder();
  const minutes = useWaterInterval();
  const character = useWaterCharacter();
  const sound = useWaterSound();
  const reducedMotion = useReducedMotion();

  return (
    <>
      <div className="cz-sub-row">
        <span id="cz-water-every">Remind me every</span>
        <div className="cz-seg" role="radiogroup" aria-labelledby="cz-water-every">
          {INTERVAL_CHOICES.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={m === minutes} className={m === minutes ? 'on' : undefined} disabled={off} onClick={() => setWaterInterval(m)}>
              {m}m
            </button>
          ))}
        </div>
      </div>
      <div className="cz-sub-row">
        <span className="cz-sub-label">
          Walking character
          <small>Off: just the message, no animation.</small>
        </span>
        <Switch small label="Walking character" on={character} set={setWaterCharacter} disabled={off} />
      </div>
      <div className="cz-sub-row">
        <span className="cz-sub-label">
          Sound
          <small>A soft two-note chime when the reminder appears.</small>
        </span>
        <Switch small label="Sound" on={sound} set={setWaterSound} disabled={off} />
      </div>
      {character && reducedMotion && (
        <p className="cz-hint">Your device asks for reduced motion, so the reminder shows as a message without the walking character.</p>
      )}
    </>
  );
}

function Switch({ label, on, set, small = false, disabled = false }: { label: string; on: boolean; set: (next: boolean) => void; small?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`cz-switch${small ? ' sm' : ''}${on ? ' on' : ''}`}
      onClick={() => set(!on)}
    >
      <i aria-hidden="true" />
    </button>
  );
}
