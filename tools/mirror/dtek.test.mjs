import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shape, upstreamBase, freshest } from './sources/dtek.mjs';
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
  assert.equal(base, `https://raw.githubusercontent.com/Baskerville42/outage-data-ua/${sha}/data`);
  assert.deepEqual(asked, [['https://api.github.com/repos/Baskerville42/outage-data-ua/commits/main', 'application/vnd.github.sha']]);
  // Within the minute the same hash serves every region, without asking again.
  assert.equal(await upstreamBase(async () => { throw new Error('asked twice'); }, 1_000_030_000), base);
  // Later, a failed lookup falls back to the branch path.
  assert.equal(
    await upstreamBase(async () => { throw new Error('403 rate limited'); }, 1_000_200_000),
    'https://raw.githubusercontent.com/Baskerville42/outage-data-ua/main/data'
  );
});

// 4 грудня 2026, 07:30 Київ: outage-data-ua last written the evening before, its authors' live mirror that morning.
const region = REGIONS.find((r) => r.id === 'kyiv-region');
const copy = (lastUpdated, update, day) => ({
  regionId: 'kyiv-region',
  lastUpdated,
  fact: { data: { [day]: { 'GPV1.2': hours({ 1: 'no', 2: 'no' }) } }, update, today: day },
  preset: { sch_names: { 'GPV1.2': 'Черга 1.2' }, time_zone: timeZone, data: { 'GPV1.2': week({ 10: 'maybe' }) } }
});
const evening = () => copy('2026-12-03T19:16:18.707Z', '03.12.2026 16:32', 1796248800);
const morning = () => copy('2026-12-04T05:16:06.222Z', '04.12.2026 06:05', 1796335200);
const at = Date.parse('2026-12-04T05:30:00Z');

test('a copy outage-data-ua has just written is served without asking the live mirror', async () => {
  const lines = [];
  const served = await freshest(region, {
    main: async () => morning(), live: async () => { throw new Error('asked'); }, now: Date.parse('2026-12-04T05:20:00Z'), log: (line) => lines.push(line)
  });
  assert.equal(served.fact.update, '04.12.2026 06:05');
  assert.deepEqual(lines, []);
});

test('outage-data-ua ten hours behind: the live mirror\'s later look at the site is served', async () => {
  const lines = [];
  const served = await freshest(region, { main: async () => evening(), live: async () => morning(), now: at, log: (line) => lines.push(line) });
  assert.equal(served.fact.update, '04.12.2026 06:05');
  assert.deepEqual(Object.keys(served.fact.data), ['1796335200'], 'today\'s table, which outage-data-ua did not have');
  assert.match(lines[0], /^kyiv-region: outage-data-ua was last written 2026-12-03T19:16:18\.707Z; serving the live mirror's of 2026-12-04T05:16:06\.222Z$/);
});

test('a live mirror that is older, broken or silent changes nothing', async () => {
  const lines = [];
  const log = (line) => lines.push(line);
  const older = await freshest(region, { main: async () => morning(), live: async () => evening(), now: Date.parse('2026-12-04T09:00:00Z'), log });
  assert.equal(older.fact.update, '04.12.2026 06:05');
  assert.deepEqual(lines, [], 'an older copy is passed over in silence');

  const broken = await freshest(region, { main: async () => evening(), live: async () => ({ ...morning(), preset: null }), now: at, log });
  assert.equal(broken.fact.update, '03.12.2026 16:32');
  assert.match(lines[0], /^kyiv-region: the live mirror's copy is invalid/);

  const silent = await freshest(region, { main: async () => evening(), live: async () => { throw new Error('HTTP 404'); }, now: at, log });
  assert.equal(silent.fact.update, '03.12.2026 16:32');
  assert.equal(lines[1], 'kyiv-region: live mirror failed: HTTP 404');
});

test('outage-data-ua not answering at all: the live mirror serves, and with both gone the first error stands', async () => {
  const lines = [];
  const log = (line) => lines.push(line);
  const served = await freshest(region, { main: async () => { throw new Error('HTTP 500'); }, live: async () => morning(), now: at, log });
  assert.equal(served.fact.update, '04.12.2026 06:05');
  assert.equal(lines[0], 'kyiv-region: outage-data-ua failed (HTTP 500); serving the live mirror\'s of 2026-12-04T05:16:06.222Z');
  await assert.rejects(
    freshest(region, { main: async () => { throw new Error('HTTP 500'); }, live: async () => { throw new Error('HTTP 404'); }, now: at, log }),
    /HTTP 500/
  );
});
