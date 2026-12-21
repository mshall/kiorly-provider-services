/**
 * Pure free/busy arithmetic. Working hours are wall-clock minutes in an IANA zone (no stored offsets, daylight saving included).
 * Output carries a status and a window only: never a title, organisation or reason.
 */
export type FreeBusyStatus = 'AVAILABLE' | 'BUSY' | 'TENTATIVELY_HELD' | 'UNKNOWN' | 'UNAVAILABLE';
export interface Window { from: Date; to: Date }
export interface Hours { weekday: number; startMinute: number; endMinute: number; timezone: string }
export interface Block extends Window { held: boolean }
export interface Segment extends Window { status: FreeBusyStatus }

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmt = new Map<string, Intl.DateTimeFormat>();
function wall(at: number, timezone: string) {
  let f = fmt.get(timezone);
  if (!f) fmt.set(timezone, (f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), weekday: WEEKDAYS.indexOf(p.weekday!), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** UTC instant of a wall-clock minute on a calendar day in a zone. */
export function zonedInstant(y: number, m: number, d: number, minutes: number, timezone: string): number {
  const target = Date.UTC(y, m - 1, d, 0, minutes);
  let at = target;
  for (let i = 0; i < 2; i++) {
    const w = wall(at, timezone);
    at += target - Date.UTC(w.y, w.m - 1, w.d, 0, w.minutes);
  }
  return at;
}

export function workingWindows(hours: Hours[], range: Window): Window[] {
  const out: Window[] = [];
  for (const h of hours) {
    // one day of margin each side covers any zone offset
    for (let t = range.from.getTime() - 86_400_000; t <= range.to.getTime() + 86_400_000; t += 86_400_000) {
      const day = new Date(t);
      const [y, m, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
      if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== h.weekday) continue;
      const from = Math.max(zonedInstant(y, m, d, h.startMinute, h.timezone), range.from.getTime());
      const to = Math.min(zonedInstant(y, m, d, h.endMinute, h.timezone), range.to.getTime());
      if (from < to) out.push({ from: new Date(from), to: new Date(to) });
    }
  }
  return out;
}

export function withinHours(hours: Hours[], w: Window): boolean {
  let covered = w.from.getTime();
  for (const x of workingWindows(hours, w).sort((a, b) => a.from.getTime() - b.from.getTime())) {
    if (x.from.getTime() <= covered) covered = Math.max(covered, x.to.getTime());
  }
  return covered >= w.to.getTime();
}

/** `uncertain`: a connected source has gone quiet, so free time cannot be asserted. */
export function freeBusy(range: Window, blocks: Block[], hours: Hours[], uncertain: boolean): Segment[] {
  const open = workingWindows(hours, range);
  const cuts = new Set([range.from.getTime(), range.to.getTime()]);
  for (const w of [...open, ...blocks]) for (const t of [w.from.getTime(), w.to.getTime()]) if (t > range.from.getTime() && t < range.to.getTime()) cuts.add(t);
  const points = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  const covers = (w: Window, from: number, to: number) => w.from.getTime() <= from && w.to.getTime() >= to;
  for (let i = 0; i + 1 < points.length; i++) {
    const [from, to] = [points[i]!, points[i + 1]!];
    const over = blocks.filter((b) => covers(b, from, to));
    let status: FreeBusyStatus;
    if (over.some((b) => !b.held)) status = 'BUSY';
    else if (over.length) status = 'TENTATIVELY_HELD';
    else if (!hours.length || uncertain) status = 'UNKNOWN';
    else status = open.some((w) => covers(w, from, to)) ? 'AVAILABLE' : 'UNAVAILABLE';
    const last = out[out.length - 1];
    if (last && last.status === status) last.to = new Date(to);
    else out.push({ from: new Date(from), to: new Date(to), status });
  }
  return out;
}
