/**
 * Calendar math on local dates written as YYYY-MM-DD. Weeks start on Monday.
 */

export function toDateString(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function parseDate(date: string): Date {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function today(): string {
  return toDateString(new Date());
}

export function addDays(date: string, days: number): string {
  const result = parseDate(date);
  result.setDate(result.getDate() + days);
  return toDateString(result);
}

/** The Monday of the week that holds `date`. */
export function weekStart(date: string): string {
  const weekday = (parseDate(date).getDay() + 6) % 7;
  return addDays(date, -weekday);
}

/** The seven dates of the week that starts on `start`. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** How many of `dates` fall in the week that starts on `start`. */
export function countInWeek(dates: Iterable<string>, start: string): number {
  const end = addDays(start, 7);
  let count = 0;
  for (const date of dates) {
    if (date >= start && date < end) {
      count += 1;
    }
  }
  return count;
}

/**
 * Consecutive weeks, up to the week of `currentDate`, in which the habit was
 * done at least `timesPerWeek` times. The current week counts once it reaches
 * the target, and does not break the streak while it is still under it.
 */
export function weekStreak(
  dates: Iterable<string>,
  timesPerWeek: number,
  currentDate: string,
): number {
  const perWeek = new Map<string, number>();
  for (const date of dates) {
    const start = weekStart(date);
    perWeek.set(start, (perWeek.get(start) ?? 0) + 1);
  }
  let start = weekStart(currentDate);
  let streak = (perWeek.get(start) ?? 0) >= timesPerWeek ? 1 : 0;
  start = addDays(start, -7);
  while ((perWeek.get(start) ?? 0) >= timesPerWeek) {
    streak += 1;
    start = addDays(start, -7);
  }
  return streak;
}

/** How many times each date appears in `dates`. */
export function countByDate(dates: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const date of dates) {
    counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  return counts;
}
