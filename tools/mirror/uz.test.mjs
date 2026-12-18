import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SITE, TRIES, factOf, fetchRegion, halvesOf, queueOf, searchURL, sinceOf, weekdayOf } from './sources/uz.mjs';
import { REGIONS, hasEmergencySignal } from './regions.mjs';
import { NATIONAL_QUEUES, hasSchedule, kyivDayStart, statusFor, validate } from './lib/canonical.mjs';

// What energy.uz.gov.ua answered on Thursday 17 December 2026, about 16:20 Kyiv time, for every address kept for the region:
// queue → the answers, in the order of `region.uz.addresses[queue]`. (The second of 1.2 was asked at 22:00: the house in Київ
// kept for it until then had stopped answering any queue, and the queue's record had not changed since 16:20.)
const ANSWERS = JSON.parse(readFileSync(new URL('./uz.fixture-2026-12-17.json', import.meta.url), 'utf8'));
const REGION = REGIONS.find((region) => region.id === 'uz-kyiv-region');
const DEC_17 = new Date('2026-12-17T14:20:00Z');
const MARK = { yes: '.', no: 'X', first: '<', second: '>' };
const row = (data, day, queue) => Array.from({ length: 24 }, (_, hour) => MARK[data[day][`GPV${queue}`][hour + 1]]).join('');
const halves = (slots) => halvesOf(slots).map((half) => (half === 'off' ? 'X' : '.')).join('');

/**
 * The service as it answered that day, with `changed` in place of some answers: url → answer, or a function of the saved one.
 * The answers are kept by queue and place, not by address: an address the region keeps for a queue is given that queue's.
 */
function service(changed = {}) {
  const saved = new Map();
  for (const [number, addresses] of Object.entries(REGION.uz.addresses)) {
    addresses.forEach((address, index) => saved.set(searchURL(REGION.uz.region, address), ANSWERS[number][index]));
  }
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    const answer = structuredClone(saved.get(url));
    const change = changed[url] ?? changed['*'];
    return typeof change === 'function' ? change(answer) : change ?? answer;
  };
  return { asked, get };
}
const first = (number) => searchURL(REGION.uz.region, REGION.uz.addresses[number][0]);
const second = (number) => searchURL(REGION.uz.region, REGION.uz.addresses[number][1]);
const QUIET = { pauseMs: 0, retryMs: 0, log: () => {} };
const read = (changed, now = DEC_17, previous = null) => fetchRegion({ ...REGION, previous }, { now, ...QUIET, get: service(changed).get });
const records = () => NATIONAL_QUEUES.map((number) => queueOf(ANSWERS[number][0], number));
const withDay = (list, day, slots, only = () => true) => list.map((record) => (
  only(record) ? { ...record, schedule: { ...record.schedule, [day]: slots }, kept: { ...record.kept, [day]: slots } } : record));
const without = (kept, days) => Object.fromEntries(Object.entries(kept).filter(([day]) => !days.includes(day)));
const withoutDay = (list, ...days) => list.map((record) => ({ ...record, schedule: without(record.schedule, days), kept: without(record.kept, days) }));
/** The records as a reading dates them: with nothing remembered, by the day the queues' records were made — Tuesday 15 December. */
const dated = (list, now = DEC_17, previous = null) => sinceOf(list, previous, now).records;
/** What a reading of `list` at `now` leaves for the next one. */
const left = (list, now, previous = null) => ({ meta: { uzKept: sinceOf(list, previous, now).kept } });

test('the region: twelve addresses asked, one after another, and a snapshot the app can show', async () => {
  assert.equal(REGION.source, 'uz');
  assert.equal(REGION.site, SITE);
  assert.ok(REGION.minIntervalMinutes >= 10, 'not every cycle');
  assert.equal(hasEmergencySignal(REGION), true);
  assert.deepEqual(Object.keys(REGION.uz.addresses), NATIONAL_QUEUES);
  for (const addresses of Object.values(REGION.uz.addresses)) {
    assert.ok(addresses.length >= 1 && addresses.length <= 2);
    for (const address of addresses) assert.ok(address.length === 3 && address.every((part) => typeof part === 'string' && part));
  }

  const { asked, get } = service();
  const snapshot = await fetchRegion({ ...REGION, previous: null }, { now: DEC_17, pauseMs: 0, retryMs: 0, get });

  assert.deepEqual(asked, NATIONAL_QUEUES.map(first));
  assert.ok(asked[5].startsWith('https://energy.uz.gov.ua/api/outages/search?type=all&region_id=21&city='));
  assert.deepEqual(validate(snapshot), []);
  assert.deepEqual(Object.keys(snapshot.preset.sch_names), NATIONAL_QUEUES.map((number) => `GPV${number}`));
  assert.equal(hasSchedule(snapshot), true);
  assert.equal(statusFor(REGION, snapshot), 'live');
  // «Дата та час останнього оновлення інформації на графіку»: the newest of the queues', 11:58 UTC.
  assert.equal(snapshot.fact.update, '17.12.2026 13:58');
  assert.equal(snapshot.fact.emergency, undefined);
  assert.equal(snapshot.fact.queueEmergency, undefined);
});

test('Thursday\'s hours of every queue: half-hours kept, «21:00-00:00» to midnight, Tuesday and Wednesday left where they are', async () => {
  const { data } = (await read()).fact;
  const day = kyivDayStart(DEC_17);

  // Tomorrow was not there yet at 16:20, and the two days before today still were.
  assert.deepEqual(Object.keys(data), [String(day)]);
  assert.deepEqual(Object.keys(queueOf(ANSWERS['3.2'][0], '3.2').schedule).sort(), ['thursday', 'tuesday', 'wednesday']);
  // «00:00-03:30», «10:30-17:30», «21:00-00:00».
  assert.equal(row(data, day, '3.2'), 'XXX<......>XXXXXX<...XXX');
  // The same rows the old page's table gave for the day, as served until that morning.
  assert.equal(row(data, day, '1.1'), '.......XXXXXXX...>XXX...');
  assert.equal(row(data, day, '2.1'), '.......XXX<.XX...>XXXX..');
  assert.equal(row(data, day, '6.2'), 'XXXXXXX.......XXXXXXX...');
  // And what the old page no longer said: the change of 13:58, «03:30-07:00» where 5.1 had 03:00.
  assert.equal(row(data, day, '5.1'), '...>XXX.......XXXXXXX...');
});

test('both addresses of a queue answer the same queue with the same hours', () => {
  for (const number of NATIONAL_QUEUES) {
    const [one, other] = ANSWERS[number].map((answer) => queueOf(answer, number));
    assert.ok(one, number);
    if (other) assert.deepEqual(other.schedule, one.schedule, number);
  }
});

test('tomorrow is there once somebody has hours under its name; a queue without any that day has light', () => {
  const day = kyivDayStart(DEC_17);
  const next = kyivDayStart(new Date('2026-12-18T10:00:00Z'));
  const data = factOf(dated(withDay(records(), 'friday', ['06:00-09:30', '18:00-20:00'], (record) => record.number !== '2.2')), DEC_17);

  assert.deepEqual(Object.keys(data), [String(day), String(next)]);
  assert.equal(row(data, next, '1.1'), '......XXX<........XX....');
  assert.equal(row(data, next, '2.2'), '.'.repeat(24));
  // An empty list is a day with no cuts for that queue, and a day all the same.
  const quiet = factOf(dated(withDay(withoutDay(records(), 'thursday'), 'thursday', [], (record) => record.number === '1.1')), DEC_17);
  assert.equal(row(quiet, day, '4.1'), '.'.repeat(24));
});

test('a day nobody has hours under is not published, and is left out', () => {
  assert.deepEqual(factOf(dated(withoutDay(records(), 'thursday')), DEC_17), {});
  // Friday morning, with nothing typed since: Thursday is yesterday's.
  const friday = new Date('2026-12-18T05:00:00Z');
  assert.deepEqual(factOf(dated(records(), friday), friday), {});
  // Records not dated at all say nothing of any day.
  assert.deepEqual(factOf(records(), DEC_17), {});
});

test('days gone by stay in the answer: no obstacle while the records are less than a week old', () => {
  // On Saturday the answer still has Tuesday — the name of the day three ahead as well as of the day four back. The queues'
  // records were made on Tuesday the 15th: nothing in them is older, and Saturday's hours are this Saturday's.
  const saturday = new Date('2026-12-19T10:00:00Z');
  const data = factOf(dated(withDay(records(), 'saturday', ['08:00-10:00']), saturday), saturday);
  assert.deepEqual(Object.keys(data), [String(kyivDayStart(saturday))]);
  assert.equal(row(data, kyivDayStart(saturday), '3.1'), '........XX..............');
  // Monday the 21st: Monday's are; Tuesday's, tomorrow's name, may be those of the 15th.
  const monday = new Date('2026-12-21T10:00:00Z');
  assert.deepEqual(Object.keys(factOf(dated(withDay(records(), 'monday', ['08:00-10:00']), monday), monday)), [String(kyivDayStart(monday))]);
});

test('a week on, a name\'s hours are the week before\'s until they are typed again', () => {
  const monday = new Date('2026-12-21T18:00:00Z');
  const tuesday = new Date('2026-12-22T06:00:00Z');
  const day = kyivDayStart(tuesday);
  // Nothing remembered: Tuesday's hours have been there since the 15th, for all the answer says.
  assert.deepEqual(factOf(dated(records(), tuesday), tuesday), {});

  // Read on Monday evening with other hours under Tuesday, and on Tuesday morning with these: typed in between.
  const before = left(withDay(records(), 'tuesday', ['01:00-02:00']), monday);
  const after = dated(records(), tuesday, before);
  assert.equal(after[0].since.tuesday, kyivDayStart(monday));
  assert.equal(after[0].since.wednesday, kyivDayStart(new Date('2026-12-15T10:00:00Z')), 'what did not change keeps its day');
  const data = factOf(after, tuesday);
  assert.deepEqual(Object.keys(data), [String(day)], 'and Wednesday, not typed again, is not tomorrow');
  assert.equal(row(data, day, '3.2'), halves(ANSWERS['3.2'][0].queues[0].schedule.tuesday).match(/../gu).map((pair) => ({ XX: 'X', '..': '.', 'X.': '<', '.X': '>' })[pair]).join(''));

  // One queue's hours not typed again while the others' were: the day cannot be shown whole, and is left out.
  const partly = left(withDay(records(), 'tuesday', ['01:00-02:00'], (record) => record.number !== '6.2'), monday);
  assert.deepEqual(factOf(dated(records(), tuesday, partly), tuesday), {});
  // A name that was not there on Monday and is on Tuesday was typed since.
  const absent = left(withoutDay(records(), 'tuesday'), monday);
  assert.deepEqual(Object.keys(factOf(dated(records(), tuesday, absent), tuesday)), [String(day)]);
  // And it stays this week's on the reading after, when nothing differs any more.
  const again = left(records(), tuesday, before);
  assert.deepEqual(Object.keys(factOf(dated(records(), tuesday, again), tuesday)), [String(day)]);
});

test('what is remembered goes out with the snapshot and comes back with the next reading', async () => {
  const thursday = await read();
  const kept = thursday.meta.uzKept;
  assert.deepEqual(Object.keys(kept), NATIONAL_QUEUES);
  assert.equal(kept['3.2'].at, kyivDayStart(DEC_17));
  assert.deepEqual(Object.keys(kept['3.2'].days).sort(), ['thursday', 'tuesday', 'wednesday']);
  assert.match(kept['3.2'].days.thursday[0], /^[0-9a-f]{12}$/u);
  assert.equal(thursday.meta.source, 'uz');

  // Ten minutes later, the same answers: the same file, to the letter.
  const later = await read({}, new Date(DEC_17.getTime() + 600_000), thursday);
  assert.deepEqual(later.meta, thursday.meta);
  assert.deepEqual(later.fact.data, thursday.fact.data);

  // A queue whose hours the page hides for a while is followed all the same: shown again, they are no newer than they were.
  const hidden = await read({ [first('5.1')]: (answer) => ({ ...answer, queue_status: null }) }, DEC_17, thursday);
  assert.deepEqual(hidden.meta.uzKept['5.1'].days, kept['5.1'].days);

  // Under the oblast's order with no queues in the answers, what was remembered is kept for the day they return.
  const bare = await read({ '*': { status: 'region_emergency', queues: [] } }, DEC_17, thursday);
  assert.deepEqual(bare.meta.uzKept, kept);
});

test('the weekday is Kyiv\'s, the night the clocks go back included', () => {
  assert.equal(weekdayOf(kyivDayStart(DEC_17)), 'thursday');
  assert.equal(weekdayOf(kyivDayStart(new Date('2026-12-17T22:30:00Z'))), 'friday');
  assert.equal(weekdayOf(kyivDayStart(new Date('2026-10-25T10:00:00Z'))), 'sunday');
  const record = { number: '1.1', created: '2026-10-23T08:00:00Z', schedule: { saturday: ['01:00-02:00'], sunday: ['03:00-04:30'] } };
  const data = factOf(dated([record], new Date('2026-10-24T10:00:00Z')), new Date('2026-10-24T10:00:00Z'));
  assert.deepEqual(Object.keys(data).map(Number), [kyivDayStart(new Date('2026-10-24T10:00:00Z')), kyivDayStart(new Date('2026-10-25T10:00:00Z'))]);
});

test('intervals: every half-hour touched, overlaps, and what is no interval refused', () => {
  assert.equal(halves(['00:00-03:30']), 'XXXXXXX' + '.'.repeat(41));
  assert.equal(halves(['07:10-08:00', '07:30-09:00']), '.'.repeat(14) + 'XXXX' + '.'.repeat(30));
  assert.equal(halves(['23:30-00:00']), '.'.repeat(47) + 'X');
  assert.equal(halves([' 9:00 - 9:20 ']), '.'.repeat(18) + 'X' + '.'.repeat(29));
  assert.equal(halves([]), '.'.repeat(48));
  for (const slot of ['10:00-08:00', '23:00-01:00', '08:00-25:00', '08:60-09:00', '08-00 10-00', '08:00', '', null, 12]) {
    assert.throws(() => halvesOf([slot]), /is not an interval of the day/u, String(slot));
  }
  assert.throws(() => halvesOf('08:00-10:00'), /not a list/u);
});

test('an answer: the queue asked for, not an oblenergo\'s, and nothing guessed from a shape not seen', () => {
  const answer = () => structuredClone(ANSWERS['3.2'][0]);
  assert.equal(queueOf(answer(), '3.2').station, 43);
  assert.equal(queueOf(answer(), '3.1'), null);

  const rem = answer();
  rem.queues[0].rem = { id: 5, message: 'Графік оприлюднює обленерго', url: 'https://example.org' };
  assert.equal(queueOf(rem, '3.2'), null);

  // No state of the queue, no hours on the page.
  const stateless = answer();
  stateless.queue_status = null;
  assert.deepEqual(queueOf(stateless, '3.2').schedule, {});
  const empty = answer();
  empty.queues[0].schedule = [];
  assert.deepEqual(queueOf(empty, '3.2').schedule, {});

  const odd = answer();
  odd.queue_status = 'queue_cancelled';
  assert.throws(() => queueOf(odd, '3.2'), /a queue's state not seen before: «queue_cancelled»/u);
  const dated = answer();
  dated.queues[0].schedule = { '2026-12-17': ['08:00-10:00'] };
  assert.throws(() => queueOf(dated, '3.2'), /a day named «2026-12-17»/u);
  const listed = answer();
  listed.queues[0].schedule = ['08:00-10:00'];
  assert.throws(() => queueOf(listed, '3.2'), /not kept by day/u);
  assert.throws(() => queueOf({ message: 'Server Error' }, '3.2'), /no list of queues/u);
  // The address taken off the queues, as the service says it: not this queue's, and not an answer to refuse.
  assert.equal(queueOf({ status: 'none', message: 'no_outages' }, '3.2'), null);
  assert.throws(() => queueOf({ status: 'none', queues: 'none' }, '3.2'), /no list of queues/u);
  assert.throws(() => queueOf(null, '3.2'), /no list of queues/u);
});

test('an address moved to another queue: the second one kept is asked; with neither, the region is refused', async () => {
  const moved = (answer) => { answer.queues[0].number = '5.1'; return answer; };
  const { asked, get } = service({ [first('3.2')]: moved });
  const said = [];
  const snapshot = await fetchRegion({ ...REGION, previous: null }, { now: DEC_17, ...QUIET, log: (line) => said.push(line), get });
  // Its answer is queue 5.1's now, and is taken for it: 5.1's own address is not asked.
  assert.equal(asked.length, 12);
  assert.deepEqual(asked.slice(5, 7), [first('3.2'), second('3.2')]);
  assert.equal(asked.includes(first('5.1')), false);
  assert.equal(row(snapshot.fact.data, kyivDayStart(DEC_17), '3.2'), 'XXX<......>XXXXXX<...XXX');
  assert.equal(said.length, 1);
  assert.match(said[0], /^uz-kyiv-region: «м\. Фастів, .+» is kept for queue 3\.2 and answers 5\.1$/u);

  await assert.rejects(read({ [first('3.2')]: moved, [second('3.2')]: (answer) => ({ ...answer, queues: [] }) }),
    /none of the addresses kept answers queue 3\.2 any more/u);
  // An address taken off the queues altogether (Київ, вул. Академіка Заболотного, 37, on the evening of 17 December 2026):
  // the second one answers for the queue, and the day is read whole.
  const gone = () => ({ status: 'none', message: 'no_outages' });
  const off = service({ [first('1.2')]: gone });
  const kept = await fetchRegion({ ...REGION, previous: null }, { now: DEC_17, pauseMs: 0, retryMs: 0, get: off.get });
  assert.equal(off.asked.length, 13);
  assert.deepEqual(off.asked.slice(1, 3), [first('1.2'), second('1.2')]);
  assert.equal(Object.keys(kept.fact.data[kyivDayStart(DEC_17)]).length, 12);
  await assert.rejects(read({ [first('1.2')]: gone, [second('1.2')]: gone }),
    /none of the addresses kept answers queue 1\.2 any more/u);

  // The only address of 2.2.
  await assert.rejects(read({ [first('2.2')]: moved }), /queue 2\.2/u);
});

test('streets moved between queues, as Фастів\'s on 18 December 2026: the queue is found at another queue\'s spare address', async () => {
  // Both addresses kept for 3.2 answer 4.2; the spare one of 4.2 answers 3.2.
  const as = (number, from) => () => { const answer = structuredClone(ANSWERS[from][0]); answer.queues[0].number = number; return answer; };
  const { asked, get } = service({ [first('3.2')]: as('4.2', '4.2'), [second('3.2')]: as('4.2', '4.2'), [second('4.2')]: as('3.2', '3.2') });
  const said = [];
  const snapshot = await fetchRegion({ ...REGION, previous: null }, { now: DEC_17, ...QUIET, log: (line) => said.push(line), get });
  const day = kyivDayStart(DEC_17);

  assert.equal(Object.keys(snapshot.fact.data[day]).length, 12);
  assert.equal(row(snapshot.fact.data, day, '3.2'), 'XXX<......>XXXXXX<...XXX');
  assert.equal(row(snapshot.fact.data, day, '4.2'), row((await read()).fact.data, day, '4.2'));
  // 4.2 was learnt on the way, so its own addresses are passed at first; then every address not asked yet is, in turn,
  // until 3.2 answers — and no further.
  assert.deepEqual(asked.slice(0, 12), [...NATIONAL_QUEUES.slice(0, 6).map(first), second('3.2'), ...['4.1', '5.1', '5.2', '6.1', '6.2'].map(first)]);
  assert.equal(asked.at(-1), second('4.2'));
  assert.ok(asked.length > 12 && asked.length <= 23);
  assert.equal(new Set(asked).size, asked.length, 'no address asked twice');
  assert.deepEqual(said.map((line) => line.replace(/^.+ is kept/u, 'kept')), [
    'kept for queue 3.2 and answers 4.2', 'kept for queue 3.2 and answers 4.2', 'kept for queue 4.2 and answers 3.2']);
});

test('«error code: 525» for a while is asked again; a refusal is not, and a service that stays down fails the region', async () => {
  const options = { now: DEC_17, pauseMs: 0, retryMs: 0 };
  const { asked, get } = service();
  let failures = 0;
  const flaky = async (url, how) => {
    assert.deepEqual(how, { retries: 0, timeoutMs: 10_000 }, 'the pauses are the reader\'s own');
    if (url === first('1.2') && failures < 3) { failures++; asked.push(url); throw Object.assign(new Error('HTTP 525'), { retry: true }); }
    return get(url);
  };
  const snapshot = await fetchRegion({ ...REGION, previous: null }, { ...options, get: flaky });
  assert.equal(asked.length, 15);
  assert.equal(row(snapshot.fact.data, kyivDayStart(DEC_17), '1.2'), '.......XXXXXXX...>XXX...');

  let down = 0;
  await assert.rejects(fetchRegion({ ...REGION, previous: null }, { ...options, get: async () => { down++; throw new Error('HTTP 525'); } }), /HTTP 525/u);
  assert.equal(down, TRIES);
  let refused = 0;
  const refusal = async () => { refused++; throw Object.assign(new Error('HTTP 403'), { retry: false }); };
  await assert.rejects(fetchRegion({ ...REGION, previous: null }, { ...options, get: refusal }), /HTTP 403/u);
  assert.equal(refused, 1);
  // No time left to wait in: the failure is the answer.
  let late = 0;
  await assert.rejects(fetchRegion({ ...REGION, previous: null }, { ...options, retryMs: 120_000, get: async () => { late++; throw new Error('HTTP 525'); } }), /HTTP 525/u);
  assert.equal(late, 1);

  await assert.rejects(fetchRegion({ ...REGION, uz: {} }, { now: DEC_17 }), /no addresses/u);
});

test('queues of two departments are two tables: refused', async () => {
  await assert.rejects(read({ [first('6.2')]: (answer) => { answer.queues[0].outage_station_id = 44; return answer; } }),
    /queues of 2 departments \(43, 44\) in one region/u);
});

test('«екстрене відключення» for one queue is that queue\'s alone; for all of them, or by the oblast\'s order, the region\'s', async () => {
  const day = kyivDayStart(DEC_17);
  const stopped = (answer) => ({ ...answer, status: 'queue_emergency', queue_status: 'queue_emergency' });

  const one = (await read({ [first('4.1')]: stopped })).fact;
  assert.deepEqual(one.queueEmergency, { queues: ['GPV4.1'], days: [day], note: 'за повідомленням Укрзалізниці, графік черги не діє через екстрене відключення' });
  assert.equal(one.emergency, undefined);
  assert.equal(row(one.data, day, '4.1'), 'XXXXXXX...>XXX.......XXX', 'its hours stay drawn, as on the page');

  const all = (await read({ '*': stopped })).fact;
  assert.deepEqual(all.emergency, [day]);
  assert.equal(all.queueEmergency, undefined);

  const order = (await read({ '*': (answer) => ({ ...answer, status: 'region_emergency' }) })).fact;
  assert.deepEqual(order.emergency, [day]);
  assert.equal(order.emergencyNote, 'за повідомленням Укрзалізниці, в області введено екстрені відключення; графіки не діють');
  assert.equal(Object.keys(order.data).length, 1);

  // The order with no queues in the answers: the warning alone, and no hours made up.
  const bare = await read({ '*': { status: 'region_emergency', queues: [] } });
  assert.deepEqual(bare.fact.emergency, [day]);
  assert.deepEqual(bare.fact.data, []);
  assert.deepEqual(validate(bare), []);
});
