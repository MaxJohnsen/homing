// Time zones, and how Homing tells an assistant when something is (spec §10). Every moment in one
// answer is in one time zone: the user's own, as the app last saw it (§4), one a search was given,
// or UTC when Homing knows neither, and an answer that has any names that zone once at its top. The
// zone is set as an answer begins, so whatever writes a moment in it, however deep, writes it the
// same way. Text kept beyond the answer, such as what a source keeps of an email, is in UTC, named
// beside its time, the same whoever keeps it.

import { AsyncLocalStorage } from 'node:async_hooks';

/** How many minutes a time zone, by its IANA name, is ahead of UTC at a moment. */
export function offsetIn(zone: string, at: Date): number {
  const named = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(named) ?? [];
  return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}

/** Whether a time zone is one by its IANA name, such as Europe/Oslo. */
export function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(zone);
  } catch {
    return false;
  }
}

/** A time zone by its canonical IANA name, such as Europe/Oslo for europe/oslo, or undefined when it isn't one. */
export function canonicalZone(zone: string): string | undefined {
  return isZone(zone) ? new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone : undefined;
}

/** The moment a day, YYYY-MM-DD, begins in a time zone. */
export function midnightIn(day: string, zone: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  // Twice, since the offset at midnight there may differ from the one at midnight in UTC.
  const first = new Date(utc.getTime() - offsetIn(zone, utc) * 60_000);
  return new Date(utc.getTime() - offsetIn(zone, first) * 60_000);
}

/** A moment as its wall time in a time zone, YYYY-MM-DDTHH:MM:SS, as a calendar takes it with the zone beside it. */
export function wallTime(at: Date, zone: string): string {
  return new Date(at.getTime() + offsetIn(zone, at) * 60_000).toISOString().slice(0, 19);
}

/** The time zone an answer tells time in, and why: given for it, the user's own as the app last saw it, or UTC when Homing knows neither. */
export interface Zone {
  zone: string;
  zoneFrom: 'given' | 'stored' | 'none';
}

const utc: Zone = { zone: 'UTC', zoneFrom: 'none' };

/** The answer being written: its time zone, and whether it has told a time in it yet. */
const answers = new AsyncLocalStorage<Zone & { told: boolean }>();

/**
 * Writes one answer for an assistant in a time zone: every moment fn writes, wherever it writes it,
 * is in that zone. The answer, the zone it ended in, and whether it told a time, for the answer to
 * name the zone once at its top.
 */
export async function telling<T>(zone: Zone, fn: () => Promise<T>): Promise<{ answer: T; zone: Zone; told: boolean }> {
  const answer = { ...zone, told: false };
  const written = await answers.run(answer, fn);
  return { answer: written, zone: { zone: answer.zone, zoneFrom: answer.zoneFrom }, told: answer.told };
}

/** The time zone of the answer being written, or UTC outside one. */
export function answerZone(): Zone {
  const answer = answers.getStore();
  return answer ? { zone: answer.zone, zoneFrom: answer.zoneFrom } : utc;
}

/** Tells the rest of the answer being written in another time zone, as a search given one does. */
export function tellIn(zone: Zone): void {
  const answer = answers.getStore();
  if (answer) Object.assign(answer, zone);
}

/**
 * A moment as an assistant reads it, in the time zone of the answer it's in, which the answer names
 * once at its top: to the minute, "2026-12-08 10:00"; to the second where it isn't on a minute, for
 * a moment to go on from, "2026-12-08 10:13:02"; the day it's on there, "2026-12-08"; or as the
 * assistant gives it back, an ISO time with the zone's offset, "2026-12-08T10:13:02+01:00", or Z in
 * UTC. Outside an answer, nothing names the zone at a top, so it's in UTC, named: "2026-12-08 09:00 UTC".
 */
export function when(at: Date, to: 'minute' | 'second' | 'day' | 'iso' = 'minute'): string {
  const answer = answers.getStore();
  if (answer) answer.told = true;
  const { zone } = answer ?? utc;
  const wall = wallTime(at, zone);
  const named = answer ? '' : ' UTC';
  if (to === 'day') return `${wall.slice(0, 10)}${named}`;
  if (to === 'minute') return `${wall.slice(0, 16).replace('T', ' ')}${named}`;
  if (to === 'second') return `${(wall.endsWith(':00') ? wall.slice(0, 16) : wall).replace('T', ' ')}${named}`;
  const minutes = offsetIn(zone, at);
  const offset = minutes === 0 ? 'Z' : `${minutes < 0 ? '-' : '+'}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')}:${String(Math.abs(minutes) % 60).padStart(2, '0')}`;
  return `${wall}${offset}`;
}

/**
 * A moment in text kept beyond the answer, such as what a source keeps of an email: in UTC to the
 * minute, named, "2026-12-08 09:00 UTC", in whatever time zone it's kept, so what a source keeps
 * never changes and the same source is kept once.
 */
export const stamped = (at: Date) => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** "January 12, 2027", from a day or a moment. */
export function longDay(at: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T12:00:00Z` : at));
}

/** The time zone an answer's days and times are in, said once at its top, and why it's that one. */
export function timesSaid({ zone, zoneFrom }: Zone): string {
  if (zoneFrom === 'given') return `Days and times here are in ${zone}, as asked.`;
  if (zoneFrom === 'stored') return `Days and times here are in ${zone}, the user's own time zone, as Homing last saw it in the app.`;
  return `Days and times here are in ${zone}: Homing doesn't know the user's time zone until they use the app.`;
}
