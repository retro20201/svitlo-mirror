/**
 * Schedule news for the people who switched it on: «Зʼявився графік на завтра», «Графік на завтра
 * змінено», «Оперативні зміни в графіку», a picture day, «Аварійні відключення».
 *
 * Unlike the silent `region-*` push (notify.mjs) these are visible alerts, because only a visible
 * alert reaches a phone where the app was force-quit, Low Power Mode is on, Background App Refresh
 * is off or it is ten at night — the ordinary state of a phone during blackouts. They go to opt-in
 * topics only: `q_<region>_<queue>`, `s_<region>` for a day published as a picture, `e_<region>`.
 * An emergency order that is some queues' alone (ЦЕК's, under ДТЕК's «Дніпро») goes to the phones
 * that hold both `e_<region>` and that queue's `q_` topic — an FCM condition, so no build has to
 * learn a new topic.
 *
 * Pure: no files, no network, the clock passed in. send-news.mjs feeds it the files being served,
 * read by lib/news-observe.mjs, and a ledger, and does the sending.
 *
 * The baseline is the ledger of what people were told (or what was adopted without telling them),
 * never the previous fetch. Comparing fetch to fetch is what turns an operator's flap — a day that
 * vanishes for ten minutes and comes back as it was — into two alerts; against the ledger it is
 * nothing. Only definite outages count, today only from the next full hour (and an outage called
 * off in the half-hour before it, see `calledOffStart`), and a change must be read twice, 90 s
 * apart, before anyone hears of it.
 */

import { createHash } from 'node:crypto';
import { kyivDayStart, kyivTomorrowStart } from './canonical.mjs';
import { SLOW_TURN_SECONDS } from './lanes.mjs';
import { REGIONS } from '../regions.mjs';

// --- Topics. Byte for byte what the app subscribes to (OutagePushSubscriber.swift); the shared
// vectors in news.test.mjs are the same table its tests use.

/**
 * A queue id as an FCM topic part: `[A-Za-z0-9]` kept, `.` → `-`, every other UTF-8 byte → `%HH`.
 * `-`, `_` and `%` are escaped too, so the encoding is injective — Тернопіль's queue labels are
 * free strings, and two of them must never share a topic.
 */
export const encQueue = (queue) => [...Buffer.from(queue, 'utf8')].map((b) =>
  (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) ? String.fromCharCode(b)
  : b === 0x2e ? '-' : '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
export const newsTopic = (region, queue) => `q_${region}_${encQueue(queue)}`;   // q_poltava_GPV3-1
export const sheetTopic = (region) => `s_${region}`;
export const emergencyTopic = (region) => `e_${region}`;
/**
 * Whoever asked for emergency alerts in the region and follows this queue. The queue's own topic is joined only with schedule
 * news switched on; a phone with emergency alerts alone is not reached, and hears of the order from the banner in the app.
 */
export const ownEmergencyCondition = (region, queue) =>
  `'${emergencyTopic(region)}' in topics && '${newsTopic(region, queue)}' in topics`;

// --- Masks: a day as 48 half-hour bits, bit i = slot i (00:00–00:30 is slot 0), kept as the 12 hex
// chars lib/news-observe.mjs reads them into.

const ALL = (1n << 48n) - 1n;
const bits = (value) => BigInt(`0x${value}`);

export function popcount(mask) {
  let count = 0;
  for (let rest = mask; rest; rest >>= 1n) count += Number(rest & 1n);
  return count;
}

// --- The Kyiv clock. `hourCycle: 'h23'`, never `hour12: false`: under Node 20's ICU the latter
// writes midnight as "24" (lib/canonical.mjs, kyivDayStart).

const KYIV_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** Kyiv wall clock. On 25 жовтня both 00:30Z and 01:30Z read 03:30 — slots are wall-clock rows. */
export function kyivClock(now = new Date()) {
  const parts = KYIV_CLOCK.formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return { hour: get('hour'), minute: get('minute') };
}

/**
 * The first slot of `day` that still matters: all of tomorrow; today from the next full hour (48,
 * nothing, at 23:xx). Anything inside the current hour is left out on purpose — Миколаїв's live
 * flag and Чернігів's folds darken the half-hour under way, and that is no news. Other days: null.
 */
export function windowStart(day, now = new Date(), days = daysOf(now)) {
  if (day === days.tomorrow) return 0;
  if (day === days.today) return 2 * (kyivClock(now).hour + 1);
  return null;
}

/**
 * Today and tomorrow in Kyiv, for whoever asks about many queues at one moment. `kyivDayStart` builds its formatters anew on
 * every call, and their memory is not the heap's: asked per queue, the tests of this file stood at 500 MB, and at 850 MB with
 * one more call per queue — on a server of 965 MB that was the cycle's tests killed, and nothing published for 26 minutes
 * (21 листопада 2026). `decide` asks once.
 */
const daysOf = (now) => ({ today: kyivDayStart(now), tomorrow: kyivTomorrowStart(now) });

/**
 * Where an outage called off still matters: `windowStart`, and in the first half of an hour the half-hour before it — the one
 * not yet begun. Прикарпаттяобленерго moves the start of a window an hour on just after that hour has begun: on 21 листопада
 * 2026 черга 5.1's 08:30–12:00 became 10:00–12:00 at 09:02, 11:00–12:00 at 10:15 and nothing at 11:03, every change inside
 * the hour under way and none of them news — a phone that could not reach the server at 10:39 still said «без світла з 10:00»
 * in a lit home. Only an outage taken out counts there: one put in is the fold `windowStart` leaves out.
 */
export function calledOffStart(day, now = new Date(), days = daysOf(now)) {
  const start = windowStart(day, now, days);
  if (start === null || day !== days.today) return start;
  return kyivClock(now).minute < 30 ? start - 1 : start;
}

/**
 * Where that half-hour is not read: Миколаїв's live flag darkens the half-hour under way, the hour's cell rounds a «можливо»
 * beside it to dark, and the flag dropping would read as the next half-hour's outage called off. Чернігів's folds do the like.
 */
const WHOLE_HOUR_ONLY = new Set(['mykolaiv', 'chernihiv']);

const windowMask = (start) => ALL ^ ((1n << BigInt(start)) - 1n);

/** The half-hour under way, as a slot of today. */
function slotNow(now) {
  const { hour, minute } = kyivClock(now);
  return 2 * hour + (minute >= 30 ? 1 : 0);
}

const darkAt = (mask, slot) => ((mask >> BigInt(slot)) & 1n) === 1n;

/**
 * Where today's list begins when the change has put an outage into what is left of the hour under way, and whether that outage
 * is on already; null otherwise. Whether a change is news is still decided from the next full hour (`windowStart`) — this is
 * only how one that is news gets told. On 29 грудня 2026 ДТЕК gave Одеса's 6.2 an outage of 16:00–17:30 at 16:00, the minute
 * it began: the alert said «Далі сьогодні без світла 17:00–17:30», and to a home dark since 16:00 that read as an outage off
 * the schedule now and one more at 17:00. The list begins at the half-hour under way, and at the hour's start where the
 * outage has run from it. Not for `WHOLE_HOUR_ONLY`: there that half-hour's dark is the reader's, not the operator's.
 */
function underWay(event, now) {
  if (WHOLE_HOUR_ONLY.has(event.region)) return null;
  const slot = slotNow(now);
  const rest = windowMask(slot) & ~windowMask(windowStart(event.day, now));
  const mask = bits(event.mask);
  const base = event.base == null ? 0n : bits(event.base);
  if ((mask & ~base & rest) === 0n) return null;
  const on = darkAt(mask, slot);
  return { on, from: on && slot % 2 === 1 && darkAt(mask, slot - 1) ? slot - 1 : slot };
}

/** The slots of `day` that begin within `ms` from now: where a new outage is near. */
function nearMask(day, now, ms) {
  const count = Math.ceil((now.getTime() + ms - day * 1000) / 1_800_000);
  return (1n << BigInt(Math.min(48, Math.max(0, count)))) - 1n;
}

/**
 * The slots of `day` that begin before this night is over (07:00 Kyiv, `isNight`); none by day. An outage a night's change
 * puts there is one people meet before they would next look at the list: it is shown as a banner (`buildMessage`).
 */
function beforeMorningMask(day, now, days) {
  if (!isNight(now)) return 0n;
  const { hour, minute } = kyivClock(now);
  const morning = (hour * 60 + minute < 7 * 60 ? days.today : days.tomorrow) * 1000 + 7 * 3600_000;
  const count = Math.ceil((morning - day * 1000) / 1_800_000);
  return (1n << BigInt(Math.min(48, Math.max(0, count)))) - 1n;
}

// --- Deciding.

/** Two fresh reads at least this far apart before anyone hears of a change. */
export const SETTLE_MS = 90_000;
/** "Nothing any more" is the claim a flap fakes best: three reads over four minutes. */
export const CANCEL_SETTLE_READS = 3;
export const CANCEL_SETTLE_MS = 4 * 60_000;
/**
 * A region unread for longer than this has been away — the server down, the source failing, a
 * GitHub relay — and on its return today is adopted without a word: whatever changed meanwhile is
 * old news, and telling it now would be telling it late and in a burst. The slowest normal reader
 * is the slow lane (lib/lanes.mjs), once SLOW_TURN_SECONDS have passed, on the next two-minute
 * tick: about every six minutes. Three of those is under 23 minutes, so the 30-minute floor holds
 * for every lane; the formula keeps the gap above three slow reads should the slow turn grow.
 */
const CYCLE_SECONDS = 120;
export const GAP_MS = Math.max(30 * 60_000, 3 * (SLOW_TURN_SECONDS + CYCLE_SECONDS) * 1000);
/** At most one alert per queue-day in this long; the latest settled state goes out after it. */
export const RATE_GAP_MS = 15 * 60_000;
/**
 * A queue-day's alerts by day. It was five, and on a day the operator revises eight to ten times that left people reading the
 * changes in the app after the fact: Полтавщина's 1.1 on 21 листопада 2026 had nine, and its reader's lock screen said
 * «графік на завтра» and nothing more. Twelve costs little — a banner replaces the one before it (`collapseId`), only the
 * first three ring, and `RATE_GAP_MS` still spaces them — and what it guards against is a source that flaps all day.
 */
export const MAX_SENDS = 12;
/**
 * Past `MAX_SENDS`, one thing is still said: an outage a change puts where the table before it had light, beginning within
 * `NEAR_MS`. While the limit was five it was often spent before the day had begun — «графік на завтра» and its evening and night revisions count
 * toward the day — and on 21 листопада 2026 Київщина's 1.1 had its fifth at 00:57; at 15:21 its evening outage moved from
 * 18:30 to 16:00, forty minutes ahead, and went out to nobody. `MAX_NEAR_SENDS` of these at most: a source that flaps is not
 * given the day.
 */
export const NEAR_MS = 3 * 3600_000;
export const MAX_NEAR_SENDS = 3;
/**
 * The night's alerts (`isNight`) are quiet, and they no longer use up the day's: on 21 листопада 2026 Полтавщина's 1.1 had
 * «графік на завтра змінено» at 22:58 and two revisions at 00:51 and 01:33, all three silent — and with its fourth and fifth
 * gone by 08:43, the five changes of the day after it reached nobody. A queue-day's night alerts count toward neither
 * `MAX_SENDS` nor `SOUNDED_SENDS`; there are at most this many of them.
 */
export const MAX_NIGHT_SENDS = 3;
export const MAX_SHEET_SENDS = 3;
/**
 * Only the first three of a queue-day ring; the rest arrive without a sound, as a banner all the same (`buildMessage`) — but
 * for an outage a change brings near (`near`), which rings by day whatever its number. On 21 листопада 2026 Полтавщина's twelve queues had five alerts each and one with a sound:
 * the operator revised the day eight to ten times, the three were gone by morning, and a man wrote that the alerts do not come.
 */
export const SOUNDED_SENDS = 3;
/** A table read off a picture people were just told about is the same news, not a new one. */
export const PICTURE_HOLD_MS = 3 * 3600_000;
/** A send that keeps failing is given up after this many tries, or this long after it settled. */
export const MAX_ATTEMPTS = 3;
export const GIVE_UP_MS = 90 * 60_000;
/** More due than this in one cycle is a bug or a broken source, not news. */
export const BREAKER = 180;

const SHEET = '#sheet';
const EMERGENCY = '#emergency';

export const emptyLedger = () => ({ v: 1, savedAt: null, regions: {}, entries: {} });

const newEntry = () => ({
  base: null, told: false, sends: 0, lastSentAt: null, pending: null, inflight: null, attempts: 0
});

/** `region|queue|day`; `#` never occurs in a queue id, because Тернопіль's adapter splits on it. */
const keyOf = (region, queue, day) => `${region}|${queue}|${day}`;
export function parseKey(key) {
  const first = key.indexOf('|');
  const last = key.lastIndexOf('|');
  return { region: key.slice(0, first), queue: key.slice(first + 1, last), day: Number(key.slice(last + 1)) };
}

const adopt = (entry, value) => Object.assign(entry, { base: value, pending: null, attempts: 0 });

/** Counts this read toward settling `value`; true once it has settled. */
function settle(entry, value, at, { reads = 2, ms = SETTLE_MS } = {}) {
  if (entry.pending?.mask === value) entry.pending.seen++;
  else Object.assign(entry, { pending: { mask: value, firstSeen: at, seen: 1 }, attempts: 0 });
  return entry.pending.seen >= reads && at - entry.pending.firstSeen >= ms;
}

/**
 * The ledger after this cycle's fresh reads, the events now due, and a line per decision.
 *
 * Kind comes from whether the ledger has an entry, not from whether anyone was told: a day adopted
 * silently at bootstrap that then changes is «змінено», never «зʼявився».
 */
export function decide({
  ledger: input, observations, now = new Date(), fingerprint, freshIds = [], carried = {}, known = REGIONS.map((region) => region.id)
}) {
  const ledger = structuredClone(input ?? emptyLedger());
  ledger.regions ??= {};
  ledger.entries ??= {};
  const { entries } = ledger;
  const at = now.getTime();
  const today = kyivDayStart(now);
  const tomorrow = kyivTomorrowStart(now);
  const days = { today, tomorrow };
  let due = [];
  const log = [];
  const entry = (key) => (entries[key] ??= newEntry());
  const held = (key, kind, why) => {
    log.push({ key, kind, outcome: `held(${why})` });
    return null;
  };
  const adopted = (key, kind, target, value, why) => {
    adopt(target, value);
    log.push({ key, kind, outcome: `adopted(${why})` });
    return null;
  };
  // Only after a failed send: an event that merely waited out its settle is not stale.
  const gaveUp = (target) =>
    target.attempts > 0 && (target.attempts >= MAX_ATTEMPTS || at - target.pending.firstSeen > GIVE_UP_MS);

  const queueEvent = (seen, { key, queue, day, value }, current) => {
    const window = windowMask(windowStart(day, now, days));
    const mask = bits(value);
    let kind;
    // The half-hour not yet begun of the hour under way, when the operator has taken an outage out of it (`calledOffStart`).
    let calledOff = false;
    if (!current || current.base === null) {
      kind = 'published';
    } else {
      const base = bits(current.base);
      const sooner = WHOLE_HOUR_ONLY.has(seen.region) ? window : windowMask(calledOffStart(day, now, days));
      calledOff = (base & ~mask & sooner & ~window) !== 0n;
      // Nothing that still matters moved: past slots drifting, the half-hour under way.
      if (((mask ^ base) & window) === 0n && !calledOff) {
        adopt(current, value);
        return null;
      }
      kind = (mask & window) === 0n ? 'cancelled' : 'revised';
    }
    const target = entry(key);
    const settled = kind === 'cancelled'
      ? settle(target, value, at, { reads: CANCEL_SETTLE_READS, ms: CANCEL_SETTLE_MS })
      : settle(target, value, at);
    if (!settled) return held(key, kind, 'settle');
    if (gaveUp(target)) return adopted(key, kind, target, value, 'gave-up');

    if (kind === 'published' && (mask & window) === 0n) {
      // A day without outages for this queue. Today that is never news; tomorrow it is only when
      // outages are on — elsewhere in the region that day, or for this queue today. Out of season
      // Полтава's daily «не прогнозується» and Telegram's 'on' padding would otherwise ring.
      if (day !== tomorrow) return adopted(key, kind, target, value, 'quiet-gate');
      const elsewhere = Object.entries(seen.days[day].masks).some(([other, m]) => other !== queue && bits(m) !== 0n);
      const todayMask = seen.days[today]?.masks[queue] ?? entries[keyOf(seen.region, queue, today)]?.base;
      if (!elsewhere && !(todayMask != null && bits(todayMask) !== 0n)) return adopted(key, kind, target, value, 'quiet-gate');
    }
    if (kind === 'published') {
      // The picture of this day went out; now it reads as a table. Within three hours that is the
      // same news; after, the table counts as a change to what people were shown — for a queue it
      // darkens. One it leaves clear stays «зʼявився … не заплановано», gated as above: «скасовано»
      // would cancel outages no one ever told it of.
      const picture = entries[keyOf(seen.region, SHEET, day)];
      if (picture?.lastSentAt != null) {
        if (at - picture.lastSentAt < PICTURE_HOLD_MS) return adopted(key, kind, target, value, 'picture');
        if ((mask & window) !== 0n) kind = 'revised';
      }
    }
    // An outage this change puts near, where the table before it had light (`NEAR_MS`): the one thing still said past the
    // day's limit, and the one alert that rings whatever its number (see `buildMessage`).
    const before = target.base === null ? 0n : bits(target.base);
    const near = (mask & ~before & window & nearMask(day, now, NEAR_MS)) !== 0n;
    // At night: an outage this change puts before the morning, where the table before it had light.
    const beforeMorning = (mask & ~before & window & beforeMorningMask(day, now, days)) !== 0n;
    const counted = target.sends - (target.quiet ?? 0);
    if (isNight(now) ? (target.quiet ?? 0) >= MAX_NIGHT_SENDS
      : counted >= MAX_SENDS && (!near || counted >= MAX_SENDS + MAX_NEAR_SENDS)) {
      return adopted(key, kind, target, value, 'cap');
    }
    if (target.lastSentAt != null && at - target.lastSentAt < RATE_GAP_MS) return held(key, kind, 'gap15');
    return {
      key, type: 'queue', region: seen.region, queue, day, kind, mask: value, base: target.base,
      quiet: seen.days[day].state === 'quiet', regionTitle: seen.title, queueName: seen.names[queue] ?? queue,
      sends: target.sends, rung: target.rung ?? target.sends, ...(near ? { near: true } : {}), ...(beforeMorning ? { beforeMorning: true } : {}), ...(calledOff ? { calledOff: true } : {}), ...(underOrder(seen, queue, day) ? { emergency: true } : {})
    };
  };

  // The queue's day is under an emergency order: its own operator's where the region's flag is not about it (ЦЕК's queues
  // under «Дніпро», `apart` — see `apartQueues`), the region's otherwise. Said with a table that cleared — see `render`.
  const underOrder = (seen, queue, day) => ((seen.apart ?? []).includes(queue)
    ? (seen.own?.days ?? []).includes(day)
    : (seen.emergency ?? []).includes(day));

  const sheetEvent = (seen, { key, day, value, isRevision }, current) => {
    if (current && current.base === value) {
      current.pending = null;
      return null;
    }
    const toldTable = Object.entries(entries).some(([other, e]) => {
      const parsed = parseKey(other);
      return parsed.region === seen.region && parsed.day === day && !parsed.queue.startsWith('#') && e.told;
    });
    const kind = (current && current.base !== null) || toldTable || isRevision ? 'sheet-revised' : 'sheet-published';
    const target = entry(key);
    if (!settle(target, value, at)) return held(key, kind, 'settle');
    if (gaveUp(target)) return adopted(key, kind, target, value, 'gave-up');
    if (target.sends >= MAX_SHEET_SENDS) return adopted(key, kind, target, value, 'cap');
    if (target.lastSentAt != null && at - target.lastSentAt < RATE_GAP_MS) return held(key, kind, 'gap15');
    return { key, type: 'sheet', region: seen.region, day, kind, mask: value, base: target.base, regionTitle: seen.title, sends: target.sends };
  };

  // Once per region-day: never repeated, and no "ended" — YASNO's flag is not that precise. The same for an order that is some
  // queues' alone, once per queue and day: `queue` is then that queue, and the event is for its followers only.
  const emergencyEvent = (seen, { key, day, value, queue }, current) => {
    if (current?.base != null) {
      current.pending = null;
      return null;
    }
    const target = entry(key);
    if (!settle(target, value, at)) return held(key, 'emergency', 'settle');
    if (gaveUp(target)) return adopted(key, 'emergency', target, value, 'gave-up');
    return {
      key, type: 'emergency', region: seen.region, day, kind: 'emergency', mask: value, base: null, regionTitle: seen.title,
      ...(queue != null ? { queue, queueName: seen.names[queue] ?? queue } : {}), sends: target.sends
    };
  };

  for (const region of freshIds) {
    const seen = observations[region];
    if (!seen) continue;
    const state = ledger.regions[region];

    const items = [];
    for (const [day, { masks }] of Object.entries(seen.days)) {
      for (const [queue, mask] of Object.entries(masks)) items.push({ type: 'queue', key: keyOf(region, queue, day), queue, day: Number(day), value: mask });
    }
    for (const [day, sheet] of Object.entries(seen.sheets)) {
      items.push({ type: 'sheet', key: keyOf(region, SHEET, day), day: Number(day), value: sheet.key, isRevision: sheet.isRevision });
    }
    for (const day of seen.emergency) items.push({ type: 'emergency', key: keyOf(region, EMERGENCY, day), day, value: '1' });
    // ЦЕК's order for its queues under «Дніпро»: a key per queue — `#emergency:GPV1005.2` — beside the region's own.
    for (const day of seen.own?.days ?? []) {
      for (const queue of seen.own.queues) {
        items.push({ type: 'emergency', key: keyOf(region, `${EMERGENCY}:${queue}`, day), day, value: '1', queue });
      }
    }
    // Observed on one side of midnight and decided on the other: only today and tomorrow are news.
    const current = items.filter((item) => item.day === today || item.day === tomorrow);
    const observed = new Set(current.map((item) => item.key));

    // 1. Bootstrap, a lost or corrupt ledger, or new adapter code: what is out now is taken as
    // known. A change of our own code is not the operator's news.
    const rebaseline = !state || state.fp !== fingerprint;
    // 1a. New code over a ledger that was following the region is not a bootstrap, and two things in its first read are the
    // operator's whatever our code became. What the old code had already seen and was waiting to confirm: the same value again
    // is the second read it waited for. And tomorrow, when the ledger holds nothing of it for the region: a day that was not
    // there is «зʼявився графік на завтра» under any code. Both were lost to a deploy on 20 листопада 2026 — «скасовано» for a
    // queue of Рівне that was settling, and tomorrow's tables of Житомир, Харків and Запоріжжя, out in the very cycle that
    // adopted everything. A change to a day the ledger knows is still taken silently: there our code may be what moved it.
    const followed = Boolean(state) && at - state.lastFreshAt <= GAP_MS;
    const knewTomorrow = Object.keys(entries).some((key) => {
      const parsed = parseKey(key);
      return parsed.region === region && parsed.day === tomorrow && !parsed.queue.startsWith(EMERGENCY);
    });
    const operators = (item, prior) => followed && (
      (prior?.pending != null && prior.pending.mask === item.value)
      || (item.type !== 'emergency' && item.day === tomorrow && !knewTomorrow)
    );
    // 2. Back after a gap: today is adopted, tomorrow is still news.
    const gap = !rebaseline && at - state.lastFreshAt > GAP_MS;
    // 3. What the adapter carried over from the served copy this time (lib/carried.mjs): the copy
    // confirming itself, no look at the operator. It settles nothing and fires nothing, and what
    // was settling waits, untouched, for the next real read.
    const kept = new Set(carried[region] ?? []);

    for (const item of current) {
      const prior = entries[item.key];
      if (rebaseline && !operators(item, prior)) {
        Object.assign(adopt(entry(item.key), item.value), { told: false });
        log.push({ key: item.key, kind: '-', outcome: 'adopted(rebaseline)' });
        continue;
      }
      if (gap && (item.day === today || item.type === 'emergency')) {
        if (prior?.base !== item.value) log.push({ key: item.key, kind: '-', outcome: 'adopted(gap)' });
        adopt(entry(item.key), item.value);
        continue;
      }
      // `'emergency'` is the region's flag held over; the queues' own order is another operator's and is not held with it.
      if (kept.has(item.type !== 'emergency' ? item.day : item.queue != null ? 'queueEmergency' : 'emergency')) {
        if (prior?.pending || prior?.base !== item.value) log.push({ key: item.key, kind: '-', outcome: 'held(carried)' });
        continue;
      }
      const event = item.type === 'queue' ? queueEvent(seen, item, prior)
        : item.type === 'sheet' ? sheetEvent(seen, item, prior)
        : emergencyEvent(seen, item, prior);
      if (event) due.push(event);
    }

    // Absent now: untouched but for what was settling. A vanished day never fires, and one that
    // comes back as it was finds its base and fires nothing either.
    for (const key of Object.keys(entries)) {
      if (parseKey(key).region === region && !observed.has(key)) entries[key].pending = null;
    }
    ledger.regions[region] = { fp: fingerprint, lastFreshAt: at };
  }

  // A burst this size is a broken parser or a renamed queue scheme, not a hundred and eighty pieces
  // of news. Nothing goes out, in either mode; it is all taken as known, and the file says so.
  let breaker = null;
  if (due.length > BREAKER) {
    breaker = { at, count: due.length, sample: due.slice(0, 10).map((event) => event.key) };
    for (const event of due) adopted(event.key, event.kind, entries[event.key], event.mask, 'breaker');
    ledger.breakerAt = at;
    due = [];
  }

  // Past days and regions no longer offered.
  const offered = new Set(known);
  for (const key of Object.keys(entries)) {
    const { region, day } = parseKey(key);
    if (!(day >= today) || !offered.has(region)) delete entries[key];
  }
  for (const region of Object.keys(ledger.regions)) if (!offered.has(region)) delete ledger.regions[region];

  return { ledger, due, log, breaker };
}

// --- After the send: what the ledger records. Shared by both modes, so turning `on` after a
// shadow week finds the same ledger a live week would have left.

export function recordSent(ledger, event, at) {
  const target = (ledger.entries[event.key] ??= newEntry());
  const level = levelOf(event, new Date(at));
  Object.assign(target, {
    base: event.mask, told: true, sends: target.sends + 1, lastSentAt: at, pending: null, inflight: null, attempts: 0,
    ...counts(target, level)
  });
}

/**
 * What a send adds besides `sends`: one to `quiet` at night, one to `rung` when it had a sound. Entries written before these
 * fields existed take their `sends` as both: as many rang as were sent, none at night — what the old rules assumed.
 */
function counts(target, level) {
  const rung = target.rung ?? target.sends;
  const quiet = target.quiet ?? 0;
  return {
    rung: rung + (level === 'active' || level === 'time-sensitive' ? 1 : 0),
    quiet: quiet + (level === 'night' ? 1 : 0)
  };
}

export function recordAdopted(ledger, event) {
  const target = (ledger.entries[event.key] ??= newEntry());
  Object.assign(target, { base: event.mask, pending: null, inflight: null, attempts: 0 });
}

/** A retryable failure: the settled state stays pending, so the next cycle decides again. */
export function recordFailed(ledger, event) {
  const target = (ledger.entries[event.key] ??= newEntry());
  target.inflight = null;
  target.attempts += 1;
  return target.attempts;
}

/**
 * Sends a killed run left in flight are counted as sent. At most once: a lost banner is better
 * than a repeated one, and the silent push still re-arms the phone's own reminders.
 */
export function assumeInflightSent(ledger) {
  const keys = [];
  for (const [key, target] of Object.entries(ledger.entries ?? {})) {
    if (!target.inflight) continue;
    // Whether it rang is not known: by day it is counted as having rung, which can only make the next ones quieter.
    const night = isNight(new Date(target.inflight.at));
    Object.assign(target, {
      base: target.inflight.mask, told: true, sends: target.sends + 1, lastSentAt: target.inflight.at,
      pending: null, inflight: null, attempts: 0, ...counts(target, night ? 'night' : 'active')
    });
    keys.push(key);
  }
  return keys;
}

// --- Texts. Ukrainian, in the app's own words; dates from these tables, not from ICU.

const WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

/** «пт, 10 жовтня». Noon of a Kyiv day is that same calendar day in UTC, whatever the offset. */
export function dayLabel(day) {
  const noon = new Date((day + 12 * 3600) * 1000);
  return `${WEEKDAYS[noon.getUTCDay()]}, ${noon.getUTCDate()} ${MONTHS[noon.getUTCMonth()]}`;
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);
const clock = (slot) => `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`;

/** `[start, end)` slot runs of a mask. Slot 48 is 24:00 — wall-clock rows, the 25-hour day too. */
export function runs(mask) {
  const found = [];
  let start = null;
  for (let slot = 0; slot <= 48; slot++) {
    const off = slot < 48 && ((mask >> BigInt(slot)) & 1n) === 1n;
    if (off && start === null) start = slot;
    if (!off && start !== null) {
      found.push([start, slot]);
      start = null;
    }
  }
  return found;
}

function intervals(mask) {
  const all = runs(mask);
  const shown = all.slice(0, 3).map(([from, to]) => `${clock(from)}–${clock(to)}`).join(', ');
  return all.length > 3 ? `${shown} і ще ${all.length - 3}` : shown;
}

/** Half-hours as «8 год 30 хв», «12 год», «30 хв». */
export function duration(slots) {
  const hours = Math.floor(slots / 2);
  if (!hours) return '30 хв';
  return slots % 2 ? `${hours} год 30 хв` : `${hours} год`;
}

/** Dark half-hours now against before: «на 1 год більше», «на 30 хв менше», or the same total. */
function delta(after, before) {
  if (after === before) return 'час змінився';
  return after > before ? `на ${duration(after - before)} більше` : `на ${duration(before - after)} менше`;
}

/**
 * The queues of a served file that the region's emergency flag is not about (`fact.queueEmergency.queues`: ЦЕК's under ДТЕК's
 * «Дніпро»), named whether or not their own operator has an order on. The caller joins them to the region's observation as
 * `apart`. Not read in lib/news-observe.mjs: that file is part of the fingerprint, and a field that moves no mask is no
 * reason for a silent first cycle.
 */
export function apartQueues(snapshot) {
  const queues = snapshot?.fact?.queueEmergency?.queues;
  return Array.isArray(queues) ? queues.filter((queue) => typeof queue === 'string') : [];
}

// What a cleared table is followed by where the day is under an emergency order (`event.emergency`): the table is said as it
// is, and so is the order. Not «оператор прибрав графік»: the region's flag is coarse (a banner may name two districts), and
// for the rest of the region the clear table is the plain truth.
const ORDER_ON = 'але оператор оголосив аварійні відключення — світло можуть вимикати без графіка.';
const ORDER_AHEAD = 'але оператор попередив про аварійні відключення — світло можуть вимикати без графіка.';

/**
 * `{ title, subtitle, body }`, or null when the day is no longer today or tomorrow. The label is
 * settled at send time, not decision time: a change decided at 23:59 and sent at 00:01 is today's.
 */
export function render(event, now = new Date()) {
  const today = kyivDayStart(now);
  const tomorrow = kyivTomorrowStart(now);
  const when = event.day === tomorrow ? 'tomorrow' : event.day === today ? 'today' : null;
  if (!when) return null;
  const date = dayLabel(event.day);

  if (event.type === 'emergency') {
    // An order for some queues alone is signed with the queue, as its schedule news is: «Дніпро · ЦЕК 5.2».
    const subtitle = event.queue != null ? `${event.regionTitle} · ${event.queueName ?? event.queue}` : event.regionTitle;
    return when === 'today'
      ? { title: 'Аварійні відключення', subtitle, body: 'Оператор вимикає світло понад графік. Сьогодні графік може не виконуватися.' }
      : { title: 'Аварійні відключення завтра', subtitle, body: `Оператор попередив про відключення понад графік на ${date}.` };
  }
  if (event.type === 'sheet') {
    return event.kind === 'sheet-published'
      ? {
          title: when === 'today' ? 'Зʼявився графік на сьогодні' : 'Зʼявився графік на завтра',
          subtitle: event.regionTitle,
          body: `Оператор опублікував графік на ${date} картинкою — відкрийте, щоб знайти свою чергу.`
        }
      : {
          title: when === 'today' ? 'Графік на сьогодні оновлено' : 'Графік на завтра оновлено',
          subtitle: event.regionTitle,
          body: 'Оператор опублікував нову версію графіка картинкою — відкрийте, щоб перевірити свою чергу.'
        };
  }

  // An outage called off in the half-hour before the next hour is counted from that half-hour: the list reads the same — the
  // slot is light now — and «на 30 хв менше» says what went.
  // An outage put into the hour under way is counted from where it is (`underWay`).
  const sooner = when === 'today' ? underWay(event, now) : null;
  const window = windowMask(sooner ? sooner.from : event.calledOff ? calledOffStart(event.day, now) : windowStart(event.day, now));
  const mask = bits(event.mask) & window;
  const off = popcount(mask);
  const was = event.base == null ? null : bits(event.base) & window;
  const before = was === null ? null : popcount(was);
  const subtitle = `${event.regionTitle} · ${event.queueName}`;
  // A change of hours says so, and says what the hours were: «Оперативні зміни в графіку» over a list of hours read as one
  // more copy of the schedule, and a person who had planned the day by the old hours could not tell which of them moved
  // (17 грудня 2026). Only where the hours before are known and differ in what is still ahead.
  const moved = was !== null && was !== 0n && off > 0 && was !== mask;
  const added = was === 0n && off > 0;

  if (when === 'today') {
    const title = event.kind === 'published' ? 'Зʼявився графік на сьогодні' : 'Оперативні зміни в графіку';
    // Under an emergency order a table that cleared is no good news: on 21 листопада 2026 ДТЕК emptied Дніпро's for the day
    // of «екстрені відключення», and twelve queues sitting in the dark were told «вимкнень не заплановано» — twice.
    if (!off) return { title, subtitle, body: event.emergency ? `За графіком далі сьогодні вимкнень немає, ${ORDER_ON}` : 'Далі сьогодні вимкнень не заплановано.' };
    // «Далі» is not the word for an outage that is on: it is said to be on, and its hours begin where it did.
    const lead = sooner?.on ? 'Вимкнення вже триває: без світла' : 'Далі сьогодні без світла';
    if (event.kind !== 'published' && moved) {
      return { title: 'Час вимкнення змінився', subtitle, body: `Сьогодні було: ${intervals(was)}. Тепер: ${intervals(mask)}${sooner?.on ? ', вимкнення вже триває' : ''} (${off === before ? 'тривалість та сама' : delta(off, before)}).` };
    }
    if (event.kind !== 'published' && added) {
      return { title: 'Сьогодні додали вимкнення', subtitle, body: `${lead} ${intervals(mask)}. За попереднім графіком вимкнень уже не було.` };
    }
    const note = event.kind === 'published' ? `разом ${duration(off)}` : before === null ? null : delta(off, before);
    return { title, subtitle, body: `${lead} ${intervals(mask)}${note ? ` (${note})` : ''}.` };
  }

  // «Скасовано» only where there were outages to cancel; a clear queue with nothing before it is
  // the gated «не заплановано», whatever the kind.
  if (event.kind === 'published' || (!off && !before)) {
    if (off) return { title: 'Зʼявився графік на завтра', subtitle, body: `${capital(date)}: без світла ${intervals(mask)} (разом ${duration(off)}).` };
    return event.quiet
      ? { title: 'Графік на завтра: без вимкнень', subtitle, body: `${capital(date)}: оператор не прогнозує вимкнень за графіком.` }
      : { title: 'Зʼявився графік на завтра', subtitle, body: `${capital(date)}: вимкнень для вашої черги не заплановано.` };
  }
  if (!off && event.emergency) {
    return { title: 'Графік на завтра змінено', subtitle, body: `${capital(date)}: за оновленим графіком вимкнень немає, ${ORDER_AHEAD}` };
  }
  if (!off) return { title: 'Вимкнення на завтра скасовано', subtitle, body: `${capital(date)}: за оновленим графіком вимкнень не заплановано.` };
  const total = `разом ${duration(off)}${before === null ? '' : `, ${delta(off, before)}`}`;
  if (moved) {
    return { title: 'Час вимкнення на завтра змінився', subtitle, body: `${capital(date)}. Було: ${intervals(was)}. Тепер: ${intervals(mask)} (${off === before ? `разом ${duration(off)}` : total}).` };
  }
  if (added) {
    return { title: 'На завтра додали вимкнення', subtitle, body: `${capital(date)}: без світла ${intervals(mask)} (разом ${duration(off)}). За попереднім графіком вимкнень не було.` };
  }
  return { title: 'Графік на завтра змінено', subtitle, body: `${capital(date)}, тепер: без світла ${intervals(mask)} (${total}).` };
}

// --- The FCM message.

function collapseId(event) {
  if (event.type === 'sheet') return `n.${event.region}.s.${event.day}`;
  if (event.type === 'emergency' && event.queue == null) return `n.${event.region}.e.${event.day}`;
  const id = event.type === 'emergency' ? `n.${event.region}.e.${event.queue}.${event.day}` : `n.${event.region}.${event.queue}.${event.day}`;
  // APNs takes at most 64 bytes, and a header is no place for a free-text Тернопіль label.
  return Buffer.byteLength(id) <= 64 && /^[\x21-\x7e]+$/.test(id)
    ? id
    : `n.${createHash('sha1').update(id).digest('hex').slice(0, 24)}`;
}

/**
 * How an alert is delivered: 'night' (quiet, see `isNight`), 'time-sensitive' for an emergency, 'active' for the first
 * `SOUNDED_SENDS` that rang by day and for an outage brought near, 'passive' after. This is what the ledger counts by;
 * what APNs is told is `buildMessage`'s, where a day's 'passive' is a banner without a sound.
 */
export function levelOf(event, now = new Date()) {
  if (isNight(now)) return 'night';
  if (event.type === 'emergency') return 'time-sensitive';
  return event.near || (event.rung ?? event.sends ?? 0) < SOUNDED_SENDS ? 'active' : 'passive';
}

/** Kyiv 22:30–07:00: without a sound, and to the list — but for an outage put before the morning, which is a banner. */
export function isNight(now = new Date()) {
  const { hour, minute } = kyivClock(now);
  const minutes = hour * 60 + minute;
  return minutes >= 22 * 60 + 30 || minutes < 7 * 60;
}

/**
 * The FCM v1 request. Every `data` value is a string, as FCM requires. A banner on the phone is
 * replaced, not stacked (collapse-id), and is dropped by APNs once its day is over (expiration).
 */
export function buildMessage(event, text, now = new Date()) {
  const { region, day } = event;
  const queue = event.type === 'queue' ? event.queue : null;
  // An emergency order of some queues alone: to the followers of the queue among those who asked for emergency alerts.
  const own = event.type === 'emergency' && event.queue != null ? event.queue : null;
  const topic = event.topic ?? (queue !== null ? newsTopic(region, queue)
    : event.type === 'sheet' ? sheetTopic(region) : emergencyTopic(region));
  // The link opens that queue's day. `data.queue` stays a schedule alert's alone: with it, the app keeps a banner about the
  // queue on screen off the screen (the table is redrawing under the person's eyes) — an emergency is said aloud all the same.
  const linked = queue ?? own;
  const link = `svitlo://day?region=${encodeURIComponent(region)}` +
    `${linked !== null ? `&queue=${encodeURIComponent(linked)}` : ''}&day=${day}`;
  // By day every alert is a banner. APNs' `passive` puts an alert in the list without one and leaves the screen dark, and the
  // day's fourth change onward went unseen: on 15 грудня 2026 Івано-Франківськ's 1.2 was revised at 14:48, its fourth alert
  // left at 14:53 and nobody saw it, beside another app's banner about the same change. Past the first three it comes
  // without a sound, which is all that sets it apart. Only the night's stay in the list — all but one kind. An outage a
  // night's change puts before the morning is a banner too, still without a sound: on 15 грудня 2026 ДТЕК published Дніпро's
  // 16th at 22:19, the alert left at 22:37 into the list, and 4.1 went dark at 00:00 with the app still showing the weekly
  // guess of a day without outages; that night Хмельницький's 5.2 was given 03:00–06:00 at 00:03, told the same unseen way.
  // The ledger still counts it as the night's (`levelOf`), so no more of them are sent than before.
  const kind = levelOf(event, now);
  const level = kind === 'night' ? (event.beforeMorning ? 'active' : 'passive') : kind === 'passive' ? 'active' : kind;
  const rings = kind === 'active' || kind === 'time-sensitive';
  return {
    message: {
      ...(own !== null && !event.topic ? { condition: ownEmergencyCondition(region, own) } : { topic }),
      data: {
        type: 'news',
        kind: event.kind,
        region,
        ...(queue !== null ? { queue } : {}),
        day: String(day),
        campaign: `news_${event.kind}`,
        deep_link: link
      },
      apns: {
        headers: {
          'apns-priority': '10',
          'apns-push-type': 'alert',
          'apns-collapse-id': collapseId(event),
          'apns-expiration': String(kyivTomorrowStart(new Date(day * 1000)))
        },
        payload: {
          aps: {
            alert: { title: text.title, subtitle: text.subtitle, body: text.body },
            ...(rings ? { sound: 'default' } : {}),
            'thread-id': `${region}.${day}`,
            'content-available': 1,
            'interruption-level': level
          }
        }
      }
    }
  };
}
