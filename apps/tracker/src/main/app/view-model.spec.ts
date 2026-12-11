import { describe, expect, it } from 'vitest';
import type { TrackerPolicyResponse, TrackerTask } from '@lexisora/shared';
import * as vm from './view-model';

/** 29 Sep 2026, IST wall-clock → epoch ms. */
const ist = (hhmm: string) => Date.parse(`2026-09-29T${hhmm}:00+05:30`);

const policy = (over: Partial<TrackerPolicyResponse> = {}): TrackerPolicyResponse => ({
  idleThresholdMin: 5,
  screenshotIntervalMin: 10,
  screenshotsEnabled: true,
  blurScreenshots: false,
  offlineRetentionDays: 7,
  desktopPunchAllowed: true,
  breakReminderMin: 120,
  shiftStart: '09:30',
  shiftEnd: '18:30',
  mode: 'PUNCH',
  audience: 'REMOTE',
  autoIdleEnabled: true,
  deductIdleFromPayroll: true,
  screenshotRetentionDays: 90,
  idleClaimsAllowed: true,
  shiftName: 'General',
  breakAllowanceMin: 60,
  modeMessage: null,
  updatedAt: '2026-09-29T04:00:00.000Z',
  serverTime: '2026-09-29T04:00:00.000Z',
  ...over,
});

const prefs = { launchAtStartup: true, showTrayWidget: true, breakReminders: true };

const TASKS: TrackerTask[] = [
  { id: 't1', key: 'AT-101', title: 'Invoice PDF export', projectName: 'Atlas' },
  { id: 't3', key: 'AT-103', title: 'Role-based menu', projectName: 'Atlas' },
  { id: 't10', key: 'AT-110', title: 'Code review', projectName: 'Atlas' },
  { id: 'int', key: 'INT-1', title: 'Stand-up & meetings', projectName: 'Internal', isStanding: true },
];

describe('status, shift and punch copy (spec T3 §1)', () => {
  it('maps engine status to the wireframe tags and tray dots', () => {
    expect(vm.statusView('OUT', false)).toEqual({ label: 'Not punched in', tone: 'tag-neutral', dot: 'OUT' });
    expect(vm.statusView('WORKING', false)).toEqual({ label: 'Working', tone: 'tag-accent', dot: 'WORKING' });
    expect(vm.statusView('WORKING', true)).toEqual({ label: 'Idle', tone: 'tag-accent', dot: 'IDLE' });
    expect(vm.statusView('BREAK', false)).toEqual({ label: 'On break', tone: 'tag-outline', dot: 'BREAK' });
  });

  it('shows the shift from the policy or "No shift assigned"', () => {
    expect(vm.shiftLabel(policy())).toBe('Shift 09:30 – 18:30');
    expect(vm.shiftLabel(null)).toBe('No shift assigned');
    expect(vm.shiftLabel(policy({ shiftStart: '' }))).toBe('No shift assigned');
  });

  it('punch helper follows the screenshot policy', () => {
    expect(vm.punchHelper(policy())).toBe('Punch in starts activity tracking and 10-minute screenshots.');
    expect(vm.punchHelper(policy({ screenshotIntervalMin: 15 }))).toBe('Punch in starts activity tracking and 15-minute screenshots.');
    expect(vm.punchHelper(policy({ screenshotsEnabled: false }))).toBe('Punch in starts activity tracking.');
  });

  it('asks to confirm a punch-out more than 30 min before shift end', () => {
    expect(vm.earlyPunchOutPrompt(ist('17:00'), policy())).toBe('Punch out before shift end (18:30)?');
    expect(vm.earlyPunchOutPrompt(ist('18:05'), policy())).toBeNull();
    expect(vm.earlyPunchOutPrompt(ist('17:00'), policy({ shiftStart: '22:00', shiftEnd: '06:00' }))).toBeNull();
    expect(vm.earlyPunchOutPrompt(ist('17:00'), null)).toBeNull();
  });

  it('half-day leave / leave / holiday: the prompt follows today\'s work end from the server', () => {
    // Second-half leave: work ends mid-shift (14:00) → no prompt at 13:50, prompt at 12:00.
    expect(vm.earlyPunchOutPrompt(ist('13:50'), policy(), '14:00')).toBeNull();
    expect(vm.earlyPunchOutPrompt(ist('12:00'), policy(), '14:00')).toBe('Punch out before your half day ends (14:00)?');
    // Full leave / holiday / weekly off: never asks.
    expect(vm.earlyPunchOutPrompt(ist('11:00'), policy(), null)).toBeNull();
    // Normal day from the server = the shift end.
    expect(vm.earlyPunchOutPrompt(ist('17:00'), policy(), '18:30')).toBe('Punch out before shift end (18:30)?');
  });
});

describe('worked clock shared with the web', () => {
  const clock = { workedSecondsClosed: 5972, deductedSeconds: 91, openSessionStart: '2026-12-03T16:12:23.728Z', breakSince: null as string | null };
  it('closed − deducted + whole seconds since the punch-in, in server time', () => {
    const open = Date.parse(clock.openSessionStart);
    expect(vm.attendanceClockSeconds(clock, open + 1752_225, 0)).toBe(5881 + 1752);
    // Local clock 2 s behind the server: the offset makes up for it.
    expect(vm.attendanceClockSeconds(clock, open + 1750_225, 2000)).toBe(5881 + 1752);
    // On break: stops at the break start.
    expect(vm.attendanceClockSeconds({ ...clock, breakSince: new Date(open + 600_500).toISOString() }, open + 900_000, 0)).toBe(5881 + 600);
    expect(vm.attendanceClockSeconds({ ...clock, openSessionStart: null }, open, 0)).toBeNull();
  });
  it('the tracker always shows the web clock, paused / resumed by its own break before the server knows', () => {
    const open = Date.parse(clock.openSessionStart);
    const st = { status: 'WORKING' as const, unsyncedDeductedSec: 0, localBreakEndAt: null, openBreakAt: null };
    // Same state as the server: exactly the web's number.
    expect(vm.deviceClockSeconds(clock, open + 1752_225, 0, st)).toBe(5881 + 1752);
    // Break started here, not synced yet: stops at its start (the web stops there once it syncs).
    expect(vm.deviceClockSeconds(clock, open + 900_000, 0, { ...st, status: 'BREAK', openBreakAt: open + 600_500 })).toBe(5881 + 600);
    // The server already has the break: its start wins.
    expect(vm.deviceClockSeconds({ ...clock, breakSince: new Date(open + 600_000).toISOString() }, open + 900_000, 0, { ...st, status: 'BREAK', openBreakAt: open + 601_000 })).toBe(5881 + 600);
    // Break ended here (120 s, not synced) while the server still says "on break": runs again, minus the break.
    const brk = { ...clock, breakSince: new Date(open + 600_000).toISOString() };
    expect(vm.deviceClockSeconds(brk, open + 900_000, 0, { ...st, unsyncedDeductedSec: 120, localBreakEndAt: open + 720_000 })).toBe(5881 + 900 - 120);
    // A sign-out break the server has but this device hasn't applied: follows the server like the web.
    expect(vm.deviceClockSeconds(brk, open + 900_000, 0, st)).toBe(5881 + 600);
    // Not tracking here (another PC records the session): still the web's number.
    expect(vm.deviceClockSeconds(clock, open + 1752_225, 0, { ...st, status: 'OUT' })).toBe(5881 + 1752);
    expect(vm.deviceClockSeconds({ ...clock, openSessionStart: null }, open, 0, st)).toBeNull();
  });
  it('start break → sync → end break → sync: the clock never jumps at any step', () => {
    const open = Date.parse(clock.openSessionStart);
    const off = 1500; // server 1.5 s ahead of this PC
    const T = open + 600_000 - off; // break pressed (local ms)
    const T2 = T + 300_000; // break ended 5 min later
    const st = { status: 'WORKING' as const, unsyncedDeductedSec: 0, localBreakEndAt: null, openBreakAt: null };
    const atStart = vm.deviceClockSeconds(clock, T, off, st)!;
    // On break, server not told yet (old baseline): frozen at the same second, 2 min later too.
    const brk1 = vm.deviceClockSeconds(clock, T + 120_000, off, { ...st, status: 'BREAK', openBreakAt: T });
    // Synced + refreshed: the server's break start.
    const srvBreak = { ...clock, breakSince: new Date(T + off).toISOString() };
    const brk2 = vm.deviceClockSeconds(srvBreak, T + 120_000, off, { ...st, status: 'BREAK', openBreakAt: T });
    expect([brk1, brk2]).toEqual([atStart, atStart]);
    // Ended here, baseline still says "on break": resumes from the same second.
    const end1 = vm.deviceClockSeconds(srvBreak, T2 + 10_000, off, { ...st, unsyncedDeductedSec: 300, localBreakEndAt: T2 });
    // Synced + refreshed: the break is in the server's deduction, nothing local left.
    const end2 = vm.deviceClockSeconds({ ...clock, deductedSeconds: clock.deductedSeconds + 300 }, T2 + 10_000, off, st);
    expect([end1, end2]).toEqual([atStart + 10, atStart + 10]);
  });
  it('break → switched account and back → end break: resumes from the frozen second, no jump ahead', () => {
    const open = Date.parse(clock.openSessionStart);
    const off = -800;
    const B = open + 1352_000; // break started (server time): the clock froze here
    const back = B + 40_000; // switched away, came back, the tracker restarted the break here
    const E = B + 76_000 - off; // "End break" pressed (local ms)
    const st = { status: 'WORKING' as const, localBreakEndAt: E, openBreakAt: null };
    const frozen = vm.attendanceClockSeconds({ ...clock, breakSince: new Date(B).toISOString() }, E, off)!;
    // The server still says "on break" from B and has nothing after it; only the last part of the break is local.
    const local = [{ from: back - off, to: E }];
    const sec = (E - (back - off)) / 1000;
    const resumed = vm.deviceClockSeconds({ ...clock, breakSince: new Date(B).toISOString() }, E + 5_000, off, { ...st, unsyncedDeductedSec: sec, unsyncedSpans: local });
    expect(resumed).toBe(frozen + 5);
    // Synced + refreshed: the whole 76 s break is in the server's deduction — the same number.
    const synced = vm.deviceClockSeconds({ ...clock, deductedSeconds: clock.deductedSeconds + 76 }, E + 5_000, off, { ...st, unsyncedDeductedSec: 0, localBreakEndAt: null });
    expect(synced).toBe(frozen + 5);
    // Idle after the break (not synced) still comes off.
    const idle = [...local, { from: E + 1_000, to: E + 3_000 }];
    expect(vm.deviceClockSeconds({ ...clock, breakSince: new Date(B).toISOString() }, E + 5_000, off, { ...st, unsyncedDeductedSec: sec + 2, unsyncedSpans: idle })).toBe(frozen + 3);
  });

  it('punched out here while offline: the clock stops — it never counts on from the old "punched in" data', () => {
    const open = Date.parse(clock.openSessionStart);
    const off = 700;
    const st = { status: 'OUT' as const, unsyncedDeductedSec: 0, localBreakEndAt: null, openBreakAt: null };
    const out = open + 3600_000 - off; // punched out 1 h in (local ms), still queued
    const atOut = 5881 + 3600;
    // Hours later, server data still says "in since open": stopped at the punch-out.
    expect(vm.deviceClockSeconds(clock, out + 3 * 3600_000, off, { ...st, localOutAt: out, queuedPunches: [{ direction: 'OUT', at: out }] })).toBe(atOut);
    // Synced but not refreshed yet (nothing queued): the engine's last punch-out still stops it.
    expect(vm.deviceClockSeconds(clock, out + 60_000, off, { ...st, localOutAt: out })).toBe(atOut);
    // Then punched in and out again offline (65 min later, 3 s): only those 3 s count, not the gap.
    const again = [{ direction: 'OUT' as const, at: out }, { direction: 'IN' as const, at: out + 3900_000 }, { direction: 'OUT' as const, at: out + 3903_000 }];
    expect(vm.deviceClockSeconds(clock, out + 4000_000, off, { ...st, localOutAt: out + 3903_000, queuedPunches: again })).toBe(atOut + 3);
    // Punched in again offline and still working: counts from that punch-in.
    const inAgain = again.slice(0, 2);
    expect(vm.deviceClockSeconds(clock, out + 3960_000, off, { ...st, status: 'WORKING', localOutAt: out, queuedPunches: inAgain })).toBe(atOut + 60);
    // On a break since 20 s after that punch-in: stops there.
    expect(vm.deviceClockSeconds(clock, out + 3960_000, off, { ...st, status: 'BREAK', openBreakAt: out + 3920_000, localOutAt: out, queuedPunches: inAgain })).toBe(atOut + 20);
    // Punched in again on the web after this punch-out (server has the newer session): the server's number.
    const webIn = { ...clock, openSessionStart: new Date(out + off + 600_000).toISOString() };
    expect(vm.deviceClockSeconds(webIn, out + 900_000, off, { ...st, localOutAt: out })).toBe(5881 + 300);
  });

  it('offset uses the middle of the round trip; ticks land just after each whole second', () => {
    expect(vm.serverOffsetMs('2026-12-03T16:00:00.000Z', Date.parse('2026-12-03T15:59:59.900Z'), Date.parse('2026-12-03T16:00:00.100Z'))).toBe(0);
    expect(vm.msToNextSecond(10_250, 10_000)).toBe(755);
    expect(vm.msToNextSecond(10_998, 10_000)).toBe(7);
    expect(vm.msToNextSecond(11_000, 10_000)).toBe(1005);
  });

  it('continuing a session never fills a server break in as work', () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    const since = 1_000_000; // last tracked segment ended here (signed out of the tracker)
    const now = since + 3_600_000;
    // No clock (old server): unchanged.
    expect(vm.attachFrom(since, now, null)).toBe(since);
    expect(vm.attachFrom(since, now, { breakSince: null })).toBe(since);
    // Still on the sign-out break: tracking starts now; the break ends when the tracker reports working.
    expect(vm.attachFrom(since, now, { breakSince: iso(since), lastBreakEnd: null })).toBe(now);
    // The break already ended (signed in on the web at +40 min): tracking starts there.
    expect(vm.attachFrom(since, now, { breakSince: null, lastBreakEnd: iso(since + 2_400_000) })).toBe(since + 2_400_000);
    // Server clock 5 s ahead of this PC.
    expect(vm.attachFrom(since, now, { breakSince: null, lastBreakEnd: iso(since + 2_400_000) }, 5_000)).toBe(since + 2_395_000);
    // An older break (before the last tracked segment) changes nothing; one "after now" is capped.
    expect(vm.attachFrom(since, now, { breakSince: null, lastBreakEnd: iso(since - 60_000) })).toBe(since);
    expect(vm.attachFrom(since, now, { breakSince: null, lastBreakEnd: iso(now + 60_000) })).toBe(now);
  });

  it('next-screenshot footer: rounds up, pauses, hides when screenshots are off', () => {
    expect(vm.nextShotLabel({ enabled: true, status: 'WORKING', paused: false, seconds: 450 })).toBe('Next screenshot in 8 min');
    expect(vm.nextShotLabel({ enabled: true, status: 'WORKING', paused: false, seconds: 5 })).toBe('Next screenshot in 1 min');
    expect(vm.nextShotLabel({ enabled: true, status: 'BREAK', paused: true, seconds: 300 })).toBe('Screenshots paused');
    expect(vm.nextShotLabel({ enabled: false, status: 'WORKING', paused: false, seconds: 300 })).toBeNull();
    expect(vm.nextShotLabel({ enabled: true, status: 'OUT', paused: false, seconds: 300 })).toBeNull();
    expect(vm.lastInputLabel(3)).toBe('Last input just now');
    expect(vm.lastInputLabel(180)).toBe('Last input 3 min ago');
  });

  it('offers "Continue tracking here" for a session opened on the web', () => {
    expect(vm.serverSessionView({ status: 'WORKING', punchedInAt: new Date(ist('09:30')).toISOString(), punchSource: 'WEB' })).toEqual({
      label: 'Punched in via web at 09:30',
      action: 'Continue tracking here',
    });
    expect(vm.serverSessionView({ status: 'OUT', punchedInAt: null, punchSource: null })).toBeNull();
  });

  it('blocks punch-in when the offline queue is older than the retention window', () => {
    const now = ist('10:00');
    const base = { online: false, queued: 6, oldestPendingAt: null, now, retentionDays: 7 };
    expect(vm.offlineBlock({ ...base, lastSyncAt: now - 8 * 86_400_000 })).toBe('Connect to the internet to sync 8 days of tracking before punching in');
    expect(vm.offlineBlock({ ...base, lastSyncAt: now - 2 * 86_400_000 })).toBeNull();
    expect(vm.offlineBlock({ ...base, online: true, lastSyncAt: now - 8 * 86_400_000 })).toBeNull();
    expect(vm.offlineBlock({ ...base, queued: 0, lastSyncAt: now - 8 * 86_400_000 })).toBeNull();
  });
});

describe('idle dialog copy (spec T3 §1)', () => {
  it('no input: threshold title and the "since" time', () => {
    const d = vm.idleDialog('NO_INPUT', ist('11:42'), null, 5, true);
    expect(d.title).toBe("You've been idle for 5 minutes");
    expect(d.body).toBe('No keyboard or mouse input since 11:42. Idle time is paused from your worked hours until you choose.');
    expect(d.claimsAllowed).toBe(true);
  });

  it('lock, sleep and app-not-running variants show the gap', () => {
    expect(vm.idleDialog('LOCK', ist('13:05'), ist('13:52'), 5, true).title).toBe('Your PC was locked from 13:05 to 13:52');
    expect(vm.idleDialog('SUSPEND', ist('13:05'), ist('13:52'), 5, true).title).toBe('Your PC was asleep from 13:05 to 13:52');
    expect(vm.idleDialog('APP_NOT_RUNNING', ist('17:10'), ist('17:55'), 5, false)).toMatchObject({
      title: "Tracker wasn't running from 17:10 to 17:55",
      claimsAllowed: false,
    });
    expect(vm.idleDialog('NO_INPUT', ist('11:42'), null, 1, true).title).toBe("You've been idle for 1 minute");
  });

  it('idle reasons from the admin: groups keep their options, resolution per kind', () => {
    const views = vm.idleReasonViews([
      { id: 'g1', label: 'Activity', kind: 'GROUP', note: 'NONE', pickCoworker: false, children: [
        { id: 'o1', label: 'Fun Friday', kind: 'BREAK', note: 'NONE', pickCoworker: false },
        { id: 'o2', label: 'Team game', kind: 'WORK', note: 'OPTIONAL', pickCoworker: true },
      ] },
      { id: 'o3', label: 'Others', kind: 'WORK', note: 'REQUIRED', pickCoworker: false },
    ], true);
    expect(views.map((v) => v.label)).toEqual(['Activity', 'Others']);
    expect(views[0].children?.map((c) => [c.label, c.resolution])).toEqual([['Fun Friday', 'BREAK'], ['Team game', 'WORKING']]);
    expect(views[1]).toMatchObject({ resolution: 'WORKING', note: 'REQUIRED' });
  });

  it('claims off (app not running): work options hidden, empty groups dropped, "Mark as idle" added', () => {
    const views = vm.idleReasonViews([
      { id: 'g1', label: 'Meeting', kind: 'GROUP', note: 'NONE', pickCoworker: false, children: [
        { id: 'o1', label: 'Client meeting', kind: 'WORK', note: 'NONE', pickCoworker: false },
      ] },
      { id: 'g2', label: 'Break', kind: 'GROUP', note: 'NONE', pickCoworker: false, children: [
        { id: 'o2', label: 'Lunch break', kind: 'BREAK', note: 'NONE', pickCoworker: false },
      ] },
    ], false);
    expect(views.map((v) => v.label)).toEqual(['Break', 'Mark as idle & resume']);
    expect(views[1].resolution).toBe('IDLE');
  });
});

describe('settings rows (spec T2 §1 / T7 §1)', () => {
  const device = { hostname: 'PRIYA-LAPTOP', pairedAt: '2026-09-29T04:10:00.000Z' };

  it('reproduces the wireframe rows with HR-locked values read-only', () => {
    const rows = vm.settingsRows({ policy: policy(), prefs, mode: 'PUNCH', device, appVersion: '1.4.2', update: null });
    expect(rows.map((r) => [r.label, r.note, r.value, r.tone])).toEqual([
      ['Auto-idle after', 'No keyboard / mouse input', '5 min · HR policy', 'tag-neutral'],
      ['Screenshots', 'Mapped to the active task', 'Every 10 min · HR policy', 'tag-neutral'],
      ['Launch at Windows start-up', 'Recommended', 'On', 'tag-accent'],
      ['Show tray widget', 'Mini timer near the clock', 'On', 'tag-accent'],
      ['Break reminders', 'Nudge after 2 hours of work', 'On', 'tag-accent'],
      ['Offline storage', 'Encrypted, syncs on reconnect', 'Up to 7 days', 'tag-neutral'],
      ['Device', 'PRIYA-LAPTOP · paired 29 Sep', 'v1.4.2', 'tag-neutral'],
    ]);
    expect(rows.filter((r) => r.toggle).map((r) => r.toggle)).toEqual(['launchAtStartup', 'showTrayWidget', 'breakReminders']);
    expect(rows.find((r) => r.key === 'device')?.action).toBe('copyDiagnostics');
  });

  it('user toggles show Off, HR-disabled reminders are locked, blur and idle-off are labelled', () => {
    const rows = vm.settingsRows({
      policy: policy({ breakReminderMin: 0, blurScreenshots: true, autoIdleEnabled: false }),
      prefs: { ...prefs, showTrayWidget: false },
      mode: 'PUNCH',
      device: null,
      appVersion: '1.4.2',
      update: null,
    });
    const by = (k: string) => rows.find((r) => r.key === k)!;
    expect(by('widget')).toMatchObject({ value: 'Off', tone: 'tag-neutral', toggle: 'showTrayWidget' });
    expect(by('breaks')).toMatchObject({ value: 'Off · HR policy', disabled: true, note: 'Turned off in your attendance policy' });
    expect(by('breaks').toggle).toBeUndefined();
    expect(by('shots').value).toBe('Every 10 min · HR policy · blurred');
    expect(by('idle').value).toBe('Off · HR policy');
    expect(rows.some((r) => r.key === 'device')).toBe(false);
  });

  it('monitor-only mode and an available update add rows', () => {
    const rows = vm.settingsRows({
      policy: policy({ mode: 'MONITOR_ONLY' }),
      prefs,
      mode: 'MONITOR_ONLY',
      device,
      appVersion: '1.4.2',
      update: { version: '1.4.3', mandatory: true, notes: null },
    });
    expect(rows.find((r) => r.key === 'mode')?.value).toBe('Monitor only · HR policy');
    expect(rows.find((r) => r.key === 'update')).toMatchObject({ label: 'Update v1.4.3 available', note: 'Required by your admin', action: 'update.open' });
  });

  it('break reminder note in hours or minutes', () => {
    expect(vm.breakReminderNote(120)).toBe('Nudge after 2 hours of work');
    expect(vm.breakReminderNote(60)).toBe('Nudge after 1 hour of work');
    expect(vm.breakReminderNote(90)).toBe('Nudge after 90 minutes of work');
  });
});

describe('task list, by-task summary and tray tooltip', () => {
  it('task rows carry today\'s per-task time and the active highlight', () => {
    const rows = vm.taskRows(TASKS, new Map([['t1', 2 * 3600 + 5 * 60], ['int', 900]]), 't1');
    expect(rows.map((r) => [r.key, r.time, r.active])).toEqual([
      ['AT-101', '2h 05m', true],
      ['AT-103', '0h 00m', false],
      ['AT-110', '0h 00m', false],
      ['INT-1', '0h 15m', false],
    ]);
  });

  it('by-task lists every assigned task (even untracked, for view), finished tasks from the known map, "No task" last', () => {
    const per = new Map<string | null, number>([
      [null, 120],
      ['t10', 1800],
      ['gone', 600],
      ['t1', 3600],
      ['t3', 0],
    ]);
    const known = new Map([['gone', { key: 'AT-099', title: 'Old bug' }]]);
    expect(vm.byTaskRows(TASKS, per, known)).toEqual([
      { key: 'AT-101', title: 'Invoice PDF export', time: '1h 00m', projectName: 'Atlas' },
      { key: 'AT-103', title: 'Role-based menu', time: '0h 00m', projectName: 'Atlas' },
      { key: 'AT-110', title: 'Code review', time: '0h 30m', projectName: 'Atlas' },
      { key: 'INT-1', title: 'Stand-up & meetings', time: '0h 00m', projectName: 'Internal' },
      { key: 'AT-099', title: 'Old bug', time: '0h 10m', projectName: undefined },
      { key: '', title: 'No task selected', time: '0h 02m', projectName: undefined },
    ]);
  });

  it('summary title switches to "Day complete" after the last punch-out', () => {
    expect(vm.summaryTitle('WORKING', 3600)).toBe('Today so far');
    expect(vm.summaryTitle('OUT', 3600)).toBe('Day complete');
    expect(vm.summaryTitle('OUT', 0)).toBe('Today so far');
  });

  it('tray tooltip replaces the wireframe text chip and stays within 127 chars', () => {
    expect(vm.trayTooltip('Working', 'WORKING', '4h 00m', { key: 'AT-101', title: 'Invoice PDF export' })).toBe('Working · 4h 00m · AT-101 Invoice PDF export');
    expect(vm.trayTooltip('Not punched in', 'OUT', '0h 00m', null)).toBe('Lexisora Tracker · Not punched in');
    const long = vm.trayTooltip('Working', 'WORKING', '4h 00m', { key: 'AT-101', title: 'x'.repeat(200) });
    expect(long.length).toBe(127);
    expect(long.endsWith('…')).toBe(true);
  });

  it('pairing helpers: countdown and permissions line', () => {
    expect(vm.countdown(581_000)).toBe('9:41');
    expect(vm.countdown(-5)).toBe('0:00');
    expect(vm.permissionsLine(undefined)).toBe('Permissions: activity monitor, screen capture');
    expect(vm.permissionsLine(['activity monitor'])).toBe('Permissions: activity monitor');
    expect(vm.PAIR_HELP).toBe('Enter this code in the web portal under My profile → Devices, or ask HR to approve it.');
    expect(vm.SCREENSHOT_AUDIENCE).toBe('Visible to your Project Lead and Reporting Manager');
  });
});

describe('start-up / wake pop-up ("Start your day?")', () => {
  const base = { reason: 'WAKE' as const, status: 'OUT' as const, mode: 'PUNCH' as const, prompting: false, punchQueued: false, workedTodaySec: 0, dismissedAt: null, now: ist('10:00') };

  it('PC start-up: always when not punched in (biometric staff too)', () => {
    expect(vm.shouldOfferStart({ ...base, reason: 'BOOT', workedTodaySec: 3600 })).toBe(true);
    expect(vm.shouldOfferStart({ ...base, reason: 'BOOT', mode: 'MONITOR_ONLY' })).toBe(true);
    expect(vm.shouldOfferStart({ ...base, reason: 'BOOT', status: 'WORKING' })).toBe(false);
  });

  it('wake / unlock: only before any work today, and 30 min after "Not now"', () => {
    expect(vm.shouldOfferStart(base)).toBe(true);
    expect(vm.shouldOfferStart({ ...base, workedTodaySec: 600 })).toBe(false);
    expect(vm.shouldOfferStart({ ...base, mode: 'MONITOR_ONLY' })).toBe(false);
    expect(vm.shouldOfferStart({ ...base, dismissedAt: ist('09:45') })).toBe(false);
    expect(vm.shouldOfferStart({ ...base, dismissedAt: ist('09:30') })).toBe(true);
  });

  it('never over the idle dialog, while punched in, or with a punch still queued', () => {
    expect(vm.shouldOfferStart({ ...base, prompting: true })).toBe(false);
    expect(vm.shouldOfferStart({ ...base, status: 'BREAK' })).toBe(false);
    expect(vm.shouldOfferStart({ ...base, punchQueued: true })).toBe(false);
  });

  it('copy: shift from the admin shift master, punch or biometric note', () => {
    const p = vm.startPromptView({ mode: 'PUNCH', shiftLabel: 'Shift 11:00 – 20:00', blocked: null, workedTodaySec: 0 });
    expect(p).toMatchObject({ title: 'Start your day?', canPunch: true });
    expect(p.body).toContain('Shift 11:00 – 20:00');
    expect(vm.startPromptView({ mode: 'PUNCH', shiftLabel: 'Shift 11:00 – 20:00', blocked: null, workedTodaySec: 7200 }).title).toBe('Back at work?');
    expect(vm.startPromptView({ mode: 'MONITOR_ONLY', shiftLabel: 'Shift 11:00 – 20:00', blocked: null, workedTodaySec: 0 }).canPunch).toBe(false);
  });
});

describe('"Your shift time is complete" pop-up', () => {
  const base = { status: 'WORKING' as const, prompting: false, workedSec: 8 * 3600, requiredSec: 8 * 3600, askedDay: null, today: '2026-12-10' };
  it('asks once the worked time reaches the shift time', () => {
    expect(vm.shouldAskShiftDone(base)).toBe(true);
    expect(vm.shouldAskShiftDone({ ...base, workedSec: 8 * 3600 - 1 })).toBe(false);
  });
  it('asks only once a day, only while working, never with the idle dialog open or nothing due', () => {
    expect(vm.shouldAskShiftDone({ ...base, askedDay: '2026-12-10' })).toBe(false);
    expect(vm.shouldAskShiftDone({ ...base, askedDay: '2026-12-09' })).toBe(true);
    expect(vm.shouldAskShiftDone({ ...base, status: 'BREAK' })).toBe(false);
    expect(vm.shouldAskShiftDone({ ...base, prompting: true })).toBe(false);
    expect(vm.shouldAskShiftDone({ ...base, requiredSec: null })).toBe(false);
    expect(vm.shouldAskShiftDone({ ...base, requiredSec: undefined })).toBe(false);
  });
  it('offers continue or punch out; biometric sessions only get OK', () => {
    const v = vm.shiftDoneView({ workedSec: 8 * 3600 + 300, shiftLabel: 'Shift 09:30 – 18:30', canPunch: true });
    expect(v.title).toBe('Your shift time is complete');
    expect(v.body).toContain('your shift (09:30 – 18:30)');
    expect(v.body).toContain('continue working, or punch out now');
    expect(vm.shiftDoneView({ workedSec: 8 * 3600, shiftLabel: 'Shift 09:30 – 18:30', canPunch: false }).body).toContain('biometric');
  });
});

describe('automatic update row in Settings', () => {
  const u = { version: '1.5.8', mandatory: false, notes: null };
  it('downloading → ready (Install now) → installing; failed offers Retry', () => {
    expect(vm.updateRow({ ...u, stage: 'downloading', progress: 42 })).toMatchObject({ label: 'Downloading update v1.5.8…', value: '42%' });
    expect(vm.updateRow({ ...u, stage: 'downloading', progress: 42 }).action).toBeUndefined();
    expect(vm.updateRow({ ...u, stage: 'ready' })).toMatchObject({ label: 'Update v1.5.8 ready', value: 'Install now', action: 'update.install' });
    expect(vm.updateRow({ ...u, stage: 'ready' }).note).toContain('after you punch out');
    expect(vm.updateRow({ ...u, stage: 'installing' })).toMatchObject({ value: 'Restarting' });
    expect(vm.updateRow({ ...u, stage: 'failed', error: 'The download is incomplete' })).toMatchObject({ value: 'Retry', action: 'update.install', note: 'The download is incomplete' });
  });
  it('no automatic install (not Windows / dev): the old Download link', () => {
    expect(vm.updateRow({ ...u, stage: 'available' })).toMatchObject({ value: 'Download', action: 'update.open' });
    expect(vm.updateRow(u)).toMatchObject({ value: 'Download', action: 'update.open' });
  });
});

describe('Windows shutdown while punched in ("You haven\'t punched out")', () => {
  const base = { status: 'WORKING' as const, mode: 'PUNCH' as const, attached: false, reasons: ['shutdown'] };
  it('holds a shutdown / restart / sign-out while working', () => {
    expect(vm.shouldHoldShutdown(base)).toBe(true);
    expect(vm.shouldHoldShutdown({ ...base, reasons: ['logoff'] })).toBe(true);
    expect(vm.shouldHoldShutdown({ ...base, attached: true })).toBe(true); // web punch-in followed here
  });
  it('lets it go when punched out, on a break, biometric, or critical', () => {
    expect(vm.shouldHoldShutdown({ ...base, status: 'OUT' })).toBe(false);
    expect(vm.shouldHoldShutdown({ ...base, status: 'BREAK' })).toBe(false);
    expect(vm.shouldHoldShutdown({ ...base, mode: 'MONITOR_ONLY', attached: true })).toBe(false);
    expect(vm.shouldHoldShutdown({ ...base, reasons: ['shutdown', 'critical'] })).toBe(false);
  });
  it('says what is happening and what to do', () => {
    const v = vm.shutdownAskView({ logoff: false, workedSec: 6 * 3600 });
    expect(v.title).toBe("You haven't punched out");
    expect(v.body).toContain('shut down or restart');
    expect(v.body).toContain('punch out');
    expect(v.body).toContain('take a break');
    expect(vm.shutdownAskView({ logoff: true, workedSec: 60 }).again).toBe('sign out');
  });
});
