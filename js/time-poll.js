// "When is everyone free?" for friends tables.
// Everyone ticks the meal times that work for them; the app shows the time that suits the most people.
// Pure functions only (no DOM, no API), so they can be unit-tested.

/** Meal times offered in the grid, as local hour/minute. */
export const MEALS = [
  { key: "lunch", h: 12, m: 0 },
  { key: "dinner", h: 18, m: 30 },
];

/** A slot that starts sooner than this can't be picked any more (people need time to get there). */
export const MIN_LEAD_MS = 60 * 60 * 1000;

/**
 * The grid: `days` days starting today, each with a lunch and a dinner slot, in local time.
 * Returns [{ day: Date (local midnight), slots: [{ key, iso, past }] }].
 */
export function pollDays(now = new Date(), days = 7) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const slots = MEALS.map((meal) => {
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), meal.h, meal.m);
      return { key: meal.key, iso: at.toISOString(), past: at.getTime() - now.getTime() < MIN_LEAD_MS };
    });
    out.push({ day, slots });
  }
  return out;
}

const ms = (x) => new Date(x).getTime();

/** Same instant? (The server may send "…+00:00" where we sent "…Z".) */
export const sameSlot = (a, b) => ms(a) === ms(b);

/**
 * Count who is free when.
 * votes: [{ user_id, slots: [iso, …] }] (one entry per person at the table, slots may be empty)
 * Returns a Map from slot time (ms) to the list of user_ids free then. Duplicate ticks count once.
 */
export function tally(votes) {
  const map = new Map();
  for (const v of votes || []) {
    const seen = new Set();
    for (const s of v.slots || []) {
      const k = ms(s);
      if (!Number.isFinite(k) || seen.has(k)) continue;
      seen.add(k);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(v.user_id);
    }
  }
  return map;
}

/**
 * The best times: the most people free first; on a tie, the earliest.
 * Slots before `now + MIN_LEAD_MS` are left out. Returns [{ iso, n, who }], at most `limit`.
 */
export function bestSlots(votes, { now = new Date(), limit = 3 } = {}) {
  const cutoff = now.getTime() + MIN_LEAD_MS;
  return [...tally(votes)]
    .filter(([k]) => k >= cutoff)
    .map(([k, who]) => ({ iso: new Date(k).toISOString(), n: who.length, who }))
    .sort((a, b) => b.n - a.n || ms(a.iso) - ms(b.iso))
    .slice(0, limit);
}

/** How many people at the table have ticked at least one time. */
export const answered = (votes) => (votes || []).filter((v) => (v.slots || []).length > 0).length;
