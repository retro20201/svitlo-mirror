import { getJSON } from '../lib/http.mjs';
import { buildSnapshot, hourStateFromHalves, kyivDayStart, queueNames, NATIONAL_QUEUES } from '../lib/canonical.mjs';

/**
 * АТ «Укрзалізниця» as an operator of a distribution system: the houses fed from the railway's own networks — by stations and
 * junctions, a few hundred addresses an oblast — get their hours from it and not from the oblenergo around them. A letter of
 * 28 November 2026 asked for them.
 *
 * Until 17 December 2026 it kept a page an oblast on uz.gov.ua with a table typed by hand; that reader is in this file's
 * history. That morning the pages began to redirect to https://energy.uz.gov.ua/outages — a page that asks for an address
 * (oblast, town, street, house) and answers with the queue of that address and the queue's hours. There is no table of all the
 * queues to read any more, so the table is put together from twelve answers: one address kept for each queue
 * (`region.uz.addresses`), the same `search` the page itself makes:
 *
 *   GET /api/outages/search?type=all&region_id=21&city=м. Фастів&street=Залізнична&house=3
 *   { "status": "queue_planned", "queue_status": "queue_planned", "address_type": "gpv",
 *     "queues": [{ "number": "3.2", "outage_station_id": 43, "rem": null, "updated_at": "2026-12-16T21:36:12.000000Z",
 *       "schedule": { "wednesday": ["00:00-03:30", "10:30-17:30", "21:00-00:00"], "thursday": [ … ] } }] }
 *
 * As seen on 17 December, 190 addresses of Київщина over all its ninety towns: all twelve queues, each with one set of hours
 * wherever the address was, and one `outage_station_id` for all of them.
 *
 * Three things the answer does not say, and what is made of them:
 *
 * — The date. Hours are kept under the name of a weekday, and the page shows «today» and «tomorrow» by looking up those two
 *   names; that Thursday the answer still had Tuesday and Wednesday in it. So a name can be last week's as well as this
 *   week's. While the days two and three ahead are absent from every queue, nothing is being kept for five days, and today's
 *   and tomorrow's names can only be this week's. Once one of them is there the answer is refused whole — the region then
 *   reads as one the mirror cannot see, with the operator's page to go to, which is true, where a guessed day would not be.
 * — A queue with no hours under a day that others have hours under: the page says «Відключення не заплановані», and so does
 *   the row. A day nobody has hours under is a day not published yet, and is left out.
 * — Whether the hours hold. `queue_status` «queue_emergency» is the page's «Графік наразі не діє через екстрене відключення»
 *   for that queue; `status` «region_emergency» is its «в області введено екстрені відключення електроенергії», shown in
 *   place of everything else. Without a `queue_status` the page draws no hours at all, and none are read.
 *
 * An address can be moved to another queue; each queue has more than one kept, asked in turn, and a queue that none of them
 * answers refuses the region. The service is asked no more often than `minIntervalMinutes` says, one request after another.
 */
const API = 'https://energy.uz.gov.ua/api/outages';
export const SITE = 'https://energy.uz.gov.ua/outages';

/** The page's own request for one address: `[town, street, house]` as its lists spell them. */
export function searchURL(region, [city, street, house]) {
  return `${API}/search?${new URLSearchParams({ type: 'all', region_id: String(region), city, street, house })}`;
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', weekday: 'long' });

/** The service's name for the weekday of a Kyiv day. */
export function weekdayOf(epoch) {
  return WEEKDAY.format(new Date((epoch + 12 * 3600) * 1000)).toLowerCase();
}

/** The Kyiv day `offset` days after the day that starts at `epoch`: noon of it is noon whichever way the clocks went. */
const dayAfter = (epoch, offset) => kyivDayStart(new Date((epoch + offset * 86400 + 12 * 3600) * 1000));

/**
 * The queue an answer gives for the address, if it is `number`. A queue with a `rem` is an oblenergo's, named so that the
 * page can send the person to that operator's site; it has no hours of the railway's.
 *
 * @returns {{ number: string, station: number|null, status: string|null, updated: string|null, schedule: Record<string, string[]> }|null}
 */
export function queueOf(answer, number) {
  // «Відключень немає» for the address itself, with no queues at all: seen on the evening of 17 December 2026 for a house
  // in Київ that had answered queue 1.2 that afternoon. The address is off the queues, not the queue off the schedule —
  // the next address kept for the queue is asked, as for one moved to another queue.
  if (answer && typeof answer === 'object' && answer.status === 'none' && answer.queues === undefined) return null;
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.queues)) throw new Error('uz: an answer with no list of queues');
  const queue = answer.queues.find((entry) => entry && !entry.rem && String(entry.number) === number);
  if (!queue) return null;

  const status = answer.queue_status ?? null;
  if (status !== null && status !== 'queue_planned' && status !== 'queue_emergency') {
    throw new Error(`uz: a queue's state not seen before: «${String(status).slice(0, 60)}»`);
  }
  // PHP writes an empty map as `[]`.
  const kept = queue.schedule == null || (Array.isArray(queue.schedule) && !queue.schedule.length) ? {} : queue.schedule;
  if (typeof kept !== 'object' || Array.isArray(kept)) throw new Error(`uz: queue ${number}: hours that are not kept by day`);
  for (const day of Object.keys(kept)) {
    if (!WEEKDAYS.includes(day)) throw new Error(`uz: queue ${number}: a day named «${day.slice(0, 40)}»`);
  }
  return {
    number,
    station: queue.outage_station_id ?? null,
    status,
    updated: typeof queue.updated_at === 'string' ? queue.updated_at : null,
    // No state, no hours on the page: «Відключення не заплановані».
    schedule: status === null ? {} : kept
  };
}

const SLOT = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

/**
 * «10:30-17:30» and its like → the day's 48 half-hours. Every half-hour an interval touches is without power, as the page
 * itself draws it; «21:00-00:00» ends at midnight.
 */
export function halvesOf(slots) {
  if (!Array.isArray(slots)) throw new Error('uz: the hours of a day are not a list');
  const halves = Array(48).fill('on');
  for (const slot of slots) {
    const match = SLOT.exec(String(slot).trim());
    const [fromHour, fromMinute, toHour, toMinute] = match ? match.slice(1).map(Number) : [];
    const from = fromHour * 60 + fromMinute;
    const to = toHour * 60 + toMinute || 24 * 60;
    if (!match || fromMinute > 59 || toMinute > 59 || to > 24 * 60 || !(from < to)) {
      throw new Error(`uz: «${String(slot).slice(0, 40)}» is not an interval of the day`);
    }
    halves.fill('off', Math.floor(from / 30), Math.ceil(to / 30));
  }
  return halves;
}

/**
 * Today's and tomorrow's rows out of the queues' answers, as the canonical `fact.data`.
 *
 * @param {Array<ReturnType<typeof queueOf>>} records one for each queue of the region
 */
export function factOf(records, now = new Date()) {
  const today = kyivDayStart(now);
  const kept = new Set(records.flatMap((record) => Object.keys(record.schedule)));
  const ahead = [2, 3].map((offset) => weekdayOf(dayAfter(today, offset))).filter((day) => kept.has(day));
  if (ahead.length) throw new Error(`uz: hours kept under ${ahead.join(' and ')}: this week's cannot be told from last week's`);

  const data = {};
  for (const epoch of [today, dayAfter(today, 1)]) {
    const day = weekdayOf(epoch);
    if (!records.some((record) => record.schedule[day])) continue;
    data[epoch] = Object.fromEntries(records.map((record) => {
      const halves = halvesOf(record.schedule[day] ?? []);
      return [
        `GPV${record.number}`,
        Object.fromEntries(Array.from({ length: 24 }, (_, hour) => [String(hour + 1), hourStateFromHalves(halves[hour * 2], halves[hour * 2 + 1])]))
      ];
    }));
  }
  return data;
}

/** All twelve answers together may take this long; past it the region is given up for the cycle. */
export const BUDGET_MS = 60_000;
/**
 * The service's origin answers «error code: 525» for some seconds at a time (17 December 2026: four tries in six seconds all
 * met it, a try eight seconds later did not). So a failed request is asked again after a pause longer than the mirror's usual
 * one, while the budget lasts; an answer that is a refusal (a 4xx, or no JSON) is not asked again.
 */
export const TRIES = 6;
const RETRY_PAUSE_MS = 5_000;

async function ask(get, url, { deadline, retryMs }) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await get(url, { retries: 0, timeoutMs: 10_000 });
    } catch (error) {
      if (error?.retry === false || attempt >= TRIES || Date.now() + retryMs > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}

const NOTE_REGION = 'за повідомленням Укрзалізниці, в області введено екстрені відключення; графіки не діють';
const NOTE_QUEUE = 'за повідомленням Укрзалізниці, графік черги не діє через екстрене відключення';

export async function fetchRegion(region, { now = new Date(), get = getJSON, pauseMs = 300, retryMs = RETRY_PAUSE_MS } = {}) {
  const { region: id, addresses } = region.uz ?? {};
  if (!id || !addresses) throw new Error(`uz adapter has no addresses for "${region.id}"`);
  const numbers = NATIONAL_QUEUES.filter((number) => addresses[number]?.length);
  if (!numbers.length) throw new Error(`uz adapter has no addresses for "${region.id}"`);

  const started = Date.now();
  const records = [];
  let regionEmergency = false;
  let asked = 0;
  for (const number of numbers) {
    let record = null;
    for (const address of addresses[number]) {
      if (Date.now() - started > BUDGET_MS) throw new Error(`uz: ${asked} answers took over ${BUDGET_MS / 1000} s`);
      if (asked++ && pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      const answer = await ask(get, searchURL(id, address), { deadline: started + BUDGET_MS, retryMs });
      if (answer?.status === 'region_emergency') regionEmergency = true;
      record = queueOf(answer, number);
      if (record) break;
    }
    // Under the oblast's order the page shows the order alone; whether the answer still carries queues is not known.
    if (!record && !regionEmergency) throw new Error(`uz: none of the addresses kept for queue ${number} answers it any more`);
    if (record) records.push(record);
  }

  const stations = [...new Set(records.map((record) => record.station))];
  if (stations.length > 1) throw new Error(`uz: queues of ${stations.length} departments (${stations.join(', ')}) in one region`);

  const today = kyivDayStart(now);
  const whole = records.length === numbers.length;
  const stamps = records.map((record) => Date.parse(record.updated ?? '')).filter(Number.isFinite);
  const snapshot = buildSnapshot({
    regionId: region.id,
    title: region.title,
    queues: queueNames(numbers),
    fact: whole ? factOf(records, now) : {},
    todayEpoch: today,
    update: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    source: 'uz'
  });

  const stopped = records.filter((record) => record.status === 'queue_emergency').map((record) => `GPV${record.number}`);
  if (regionEmergency || (stopped.length && stopped.length === numbers.length)) {
    return { ...snapshot, fact: { ...snapshot.fact, emergency: [today], emergencyNote: regionEmergency ? NOTE_REGION : NOTE_QUEUE } };
  }
  if (stopped.length) {
    return { ...snapshot, fact: { ...snapshot.fact, queueEmergency: { queues: stopped, days: [today], note: NOTE_QUEUE } } };
  }
  return snapshot;
}
