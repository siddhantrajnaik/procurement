// Booking times, to the minute. The database keeps them as 'HH:MM:SS'; an overnight booking is saved as two parts,
// tonight until '24:00:00' and tomorrow from '00:00:00', because each booking must end later on its own day.

export const DAY_MIN = 24 * 60;
export const STEP_MIN = 15; // times go in quarter hours

/** 'HH:MM' or 'HH:MM:SS' to minutes past midnight ('24:00' is 1440). */
export function toMin(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** Minutes past midnight to the database's 'HH:MM:SS'. */
export function toTime(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00`;
}

/** 9 AM, 9:30 AM, 12 PM; 1440 reads as midnight (the end of an overnight evening part). */
export function fmtMin(min: number): string {
  if (min >= DAY_MIN) return 'midnight';
  const h = Math.floor(min / 60);
  const m = min % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export const fmtTime = (time: string) => fmtMin(toMin(time));

/** The other half of an overnight booking, if this booking is one: same item and person, meeting at midnight. */
export function overnightPartner<T extends { id: string; itemId: string; date: string; startTime: string; endTime: string; status: string; bookedBy?: { id: string } | null }>(
  b: T,
  all: T[],
  addDays: (date: string, n: number) => string
): T | undefined {
  const same = (x: T) => x.id !== b.id && x.itemId === b.itemId && x.status === 'confirmed' && x.bookedBy?.id === b.bookedBy?.id;
  if (toMin(b.endTime) >= DAY_MIN) return all.find((x) => same(x) && x.date === addDays(b.date, 1) && toMin(x.startTime) === 0);
  if (toMin(b.startTime) === 0) return all.find((x) => same(x) && x.date === addDays(b.date, -1) && toMin(x.endTime) >= DAY_MIN);
  return undefined;
}
