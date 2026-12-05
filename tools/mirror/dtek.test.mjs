import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shape, upstreamBase, wentBack } from './sources/dtek.mjs';
import { validate } from './lib/canonical.mjs';
import { REGIONS } from './regions.mjs';

const week = (marks = {}) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) =>
  [String(day), Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), marks[i + 1] ?? 'yes']))]));
const hours = (marks = {}) => Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), marks[i + 1] ?? 'yes']));
const timeZone = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), ['', '', '']]));
const kyiv = REGIONS.find((r) => r.id === 'kyiv');

// ДТЕК Київ as published on 6 October 2026, cut down: groups «N.1» clear all week in the template,
// a leftover «1.2» row with possible hours, and a day table that uses only «N.1».
const payload = () => ({
  regionId: 'kyiv',
  fact: { data: { 1791234000: { 'GPV1.1': hours({ 17: 'no' }), 'GPV2.1': hours() } }, update: '06.10.2026 12:41', today: 1791234000 },
  preset: {
    sch_names: { 'GPV1.1': 'Черга 1.1', 'GPV1.2': 'Черга 1.2', 'GPV2.1': 'Черга 2.1', 'GPV2.2': 'Черга 2.2' },
    time_zone: timeZone,
    data: { 'GPV1.1': week(), 'GPV1.2': week({ 10: 'maybe' }), 'GPV2.1': week() }
  }
});

test('a template that marks nothing for the groups in use is dropped, and so are the old queues', () => {
  const snapshot = shape(payload(), kyiv);
  assert.deepEqual(snapshot.preset.data, {});
  assert.deepEqual(Object.keys(snapshot.preset.sch_names), ['GPV1.1', 'GPV2.1']);
  assert.equal(snapshot.fact.data[1791234000]['GPV1.1']['17'], 'no', 'the day table is untouched');
  assert.deepEqual(validate(snapshot), []);
});

test('the moment the template marks anything again, it is kept', () => {
  const marked = payload();
  marked.preset.data['GPV2.1'] = week({ 19: 'maybe' });
  const snapshot = shape(marked, kyiv);
  assert.deepEqual(Object.keys(snapshot.preset.data), ['GPV1.1', 'GPV2.1']);
});

test('a region without a pattern keeps its template and every queue', () => {
  const region = { id: 'odesa', title: 'Одеса' };
  const snapshot = shape(payload(), region);
  assert.deepEqual(Object.keys(snapshot.preset.data), ['GPV1.1', 'GPV1.2', 'GPV2.1']);
  assert.equal(Object.keys(snapshot.preset.sch_names).length, 4);
});

// ДТЕК Дніпро as published at 07:21 on 26 November 2026, cut down: the day table has the new queues «N.1» only, the page still
// names «N.2» and carries the template row of the old 2.2, and ЦЕК's queues have both halves and no day table of ДТЕК's.
test('Дніпро: the old queues «N.2» go with their template rows, the eighteen and ЦЕК\'s stay', () => {
  const dnipro = REGIONS.find((r) => r.id === 'dnipro');
  const snapshot = shape({
    regionId: 'dnipro',
    fact: { data: { 1795644000: { 'GPV2.1': hours({ 11: 'no' }), 'GPV18.1': hours({ 1: 'no' }) } }, update: '26.11.2026 07:21', today: 1795644000 },
    preset: {
      sch_names: {
        'GPV2.1': 'Черга 2.1', 'GPV2.2': 'Черга 2.2', 'GPV18.1': 'Черга 18.1', 'GPV18.2': 'Черга 18.2',
        'GPV1005.1': 'ЦЕК 5.1', 'GPV1005.2': 'ЦЕК 5.2'
      },
      time_zone: timeZone,
      data: {
        'GPV2.1': week({ 5: 'maybe' }), 'GPV2.2': week({ 5: 'maybe' }), 'GPV18.1': week({ 9: 'maybe' }),
        'GPV1005.1': week({ 7: 'maybe' }), 'GPV1005.2': week({ 8: 'maybe' })
      }
    }
  }, dnipro);
  assert.deepEqual(Object.keys(snapshot.preset.sch_names), ['GPV2.1', 'GPV18.1', 'GPV1005.1', 'GPV1005.2']);
  assert.deepEqual(Object.keys(snapshot.preset.data), ['GPV2.1', 'GPV18.1', 'GPV1005.1', 'GPV1005.2']);
  assert.equal(snapshot.fact.data[1795644000]['GPV18.1']['1'], 'no', 'the day table is untouched');
  assert.deepEqual(validate(snapshot), []);
});

test('outage-data-ua is read at its newest commit, past the raw cache, and by branch if that fails', async () => {
  const sha = 'c89ea99d615f0123456789abcdef0123456789ab';
  const asked = [];
  const base = await upstreamBase(async (url, options) => { asked.push([url, options.headers.accept]); return sha + '\n'; }, 1_000_000_000);
  assert.equal(base, `https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/${sha}/data`);
  assert.deepEqual(asked, [['https://api.github.com/repos/uapowerguardkit/outage-data-ua/commits/main', 'application/vnd.github.sha']]);
  // Within the minute the same hash serves every region, without asking again.
  assert.equal(await upstreamBase(async () => { throw new Error('asked twice'); }, 1_000_030_000), base);
  // Later, a failed lookup falls back to the branch path.
  assert.equal(
    await upstreamBase(async () => { throw new Error('403 rate limited'); }, 1_000_200_000),
    'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data'
  );
});

// 4 грудня 2026, 15:06 Київ: under the name outage-data-ua had left, a snapshot of 30 листопада.
test('a copy read days before the one already published is refused, in words the log can be searched for', () => {
  const published = { lastUpdated: '2026-12-04T12:45:01.676Z' };
  const snapshot = { lastUpdated: '2026-11-30T08:21:05.556Z' };
  assert.equal(
    wentBack(snapshot, published, Date.parse('2026-12-04T13:06:00Z')),
    'outage-data-ua went back: its copy was read 2026-11-30T08:21:05.556Z, the one published 2026-12-04T12:45:01.676Z'
  );
});

test('a later copy, the same copy and a step of minutes are taken', () => {
  const now = Date.parse('2026-12-04T13:06:00Z');
  const published = { lastUpdated: '2026-12-04T12:45:01.676Z' };
  assert.equal(wentBack({ lastUpdated: '2026-12-04T12:58:40.000Z' }, published, now), null);
  assert.equal(wentBack({ lastUpdated: '2026-12-04T12:45:01.676Z' }, published, now), null, 'a frozen upstream is old, not gone back');
  // The raw cache on a read by branch, or a copy YASNO alone made and stamped with its own hour.
  assert.equal(wentBack({ lastUpdated: '2026-12-04T12:31:00.000Z' }, published, now), null);
  assert.equal(wentBack({ lastUpdated: '2026-12-04T11:46:00.000Z' }, published, now), null);
  assert.match(wentBack({ lastUpdated: '2026-12-04T11:44:00.000Z' }, published, now), /went back/);
});

test('nothing to measure against refuses nothing: no file yet, no stamp, a stamp from the future', () => {
  const now = Date.parse('2026-12-04T13:06:00Z');
  const snapshot = { lastUpdated: '2026-11-30T08:21:05.556Z' };
  assert.equal(wentBack(snapshot, null, now), null);
  assert.equal(wentBack(snapshot, { fact: {} }, now), null);
  assert.equal(wentBack({ fact: {} }, { lastUpdated: '2026-12-04T12:45:01.676Z' }, now), null);
  assert.equal(wentBack(snapshot, { lastUpdated: '2026-12-05T09:00:00.000Z' }, now), null, 'or a wrong stamp would lock the region for good');
});
