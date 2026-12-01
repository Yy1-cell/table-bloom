import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { pollDays, tally, bestSlots, answered, sameSlot, MIN_LEAD_MS } from "../../js/time-poll.js";

const H = 3600e3;

test("pollDays: 7 days × lunch and dinner, in order", () => {
  const now = new Date(2026, 11, 1, 9, 0); // Tue 9:00
  const days = pollDays(now);
  assert.equal(days.length, 7);
  assert.ok(days.every((d) => d.slots.length === 2));
  const all = days.flatMap((d) => d.slots.map((s) => new Date(s.iso).getTime()));
  assert.deepEqual(all, [...all].sort((a, b) => a - b));
  assert.equal(new Date(days[0].slots[0].iso).getHours(), 12);
  assert.equal(new Date(days[0].slots[1].iso).getMinutes(), 30);
});

test("pollDays: times that start within an hour can't be picked", () => {
  const now = new Date(2026, 11, 1, 11, 30);
  const [today] = pollDays(now);
  assert.equal(today.slots[0].past, true); // lunch at 12:00 is only 30 min away
  assert.equal(today.slots[1].past, false); // dinner at 18:30
});

test("tally: counts each person once per time", () => {
  const a = "2026-12-03T23:30:00.000Z";
  const m = tally([{ user_id: "u1", slots: [a, a] }, { user_id: "u2", slots: [a] }, { user_id: "u3", slots: [] }]);
  assert.deepEqual(m.get(Date.parse(a)), ["u1", "u2"]);
});

test("sameSlot: equal instants written differently", () => {
  assert.ok(sameSlot("2026-12-03T23:30:00Z", "2026-12-03T23:30:00.000+00:00"));
  assert.ok(!sameSlot("2026-12-03T23:30:00Z", "2026-12-03T23:31:00Z"));
});

test("bestSlots: most people first, then earliest", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const t1 = "2026-12-02T17:00:00.000Z", t2 = "2026-12-03T17:00:00.000Z", t3 = "2026-12-04T17:00:00.000Z";
  const votes = [
    { user_id: "a", slots: [t1, t2] },
    { user_id: "b", slots: [t2, t3] },
    { user_id: "c", slots: [t3, t2] },
  ];
  const best = bestSlots(votes, { now });
  assert.equal(best[0].iso, t2);
  assert.equal(best[0].n, 3);
  assert.equal(best[1].iso, t3); // 2 people, and earlier than nothing else with 2
  assert.equal(answered(votes), 3);
  assert.equal(answered([{ user_id: "x", slots: [] }]), 0);
});

test("bestSlots: leaves out times that are too soon", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const soon = new Date(now.getTime() + MIN_LEAD_MS / 2).toISOString();
  assert.deepEqual(bestSlots([{ user_id: "a", slots: [soon] }], { now }), []);
});

// Property: the first answer is never beaten, counts never exceed the number of people, and nobody is counted twice.
const isoArb = fc.integer({ min: 0, max: 40 }).map((h) => new Date(Date.UTC(2026, 11, 5) + h * 3 * H).toISOString());
const votesArb = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 4 }), { minLength: 0, maxLength: 8 })
  .chain((ids) => fc.tuple(...ids.map((id) => fc.array(isoArb, { maxLength: 10 }).map((slots) => ({ user_id: id, slots })))));

test("property: best time has the most people free", () => {
  fc.assert(fc.property(votesArb, (votes) => {
    const now = new Date(Date.UTC(2026, 11, 1));
    const all = bestSlots(votes, { now, limit: 1000 });
    if (!all.length) return votes.every((v) => v.slots.length === 0);
    const top = all[0].n;
    return all.every((s, i) => s.n <= top && s.n <= votes.length && new Set(s.who).size === s.who.length
      && (i === 0 || all[i - 1].n > s.n || (all[i - 1].n === s.n && Date.parse(all[i - 1].iso) < Date.parse(s.iso))));
  }));
});
