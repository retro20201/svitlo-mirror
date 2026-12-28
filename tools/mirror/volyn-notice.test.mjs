import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedOf, idOf, isDue, lastDayOf, noticesOf, publishVolynNews, PAGE as ADDRESS } from './lib/volyn-notice.mjs';
import { decide, emptyPostsLedger } from './lib/posts-push.mjs';

// energy.volyn.ua's schedule page as this server was given it on the evening of 28 December 2026: the part between the menu
// and the address search, the rest cut away.
const PAGE = await readFile(fileURLToPath(new URL('./volyn.fixture-page-2026-12-28.html', import.meta.url)), 'utf8');
const NOTICE = '28.12.2026 будуть застосовуватись заходи обмеження споживання лише у Камінь-Каширському та Ковельському районах '
  + 'Волинської області (для інших районів області без обмежень).';
const EVENING = new Date('2026-12-28T19:00:00Z');
const page = (above) => `<div class="container"><h4>Графіки погодинного відключення</h4>${above}`
  + '<div><iframe height="1200px" src = "https://voe-poweron.inneti.net/schedule_queues" class="w-100"></iframe></div></div>';

test('the red line over the schedule is read, and the page\'s standing paragraphs are not', () => {
  assert.deepEqual(noticesOf(PAGE), [NOTICE]);
});

test('no red line is no notice; a page without the schedule\'s frame is not this page', () => {
  assert.deepEqual(noticesOf(page('<p>Час відключення може відрізнятись від заявленого у графіку на 20-30 хвилин.</p>')), []);
  assert.throws(() => noticesOf('<html><body><h1>Attention Required!</h1><p class="text-danger">Sorry, you have been blocked</p></body></html>'), /frame/u);
  assert.throws(() => noticesOf(''), /frame/u);
});

test('red is the page\'s class or a colour written out; a label, a repeat and what stands under the frame are left', () => {
  const above = '<p class="mb-2 text-danger fw-bold">Увага!</p>'
    + '<p><span style="color: red">29.12.2026 графіки погодинних відключень не&nbsp;застосовуються.</span></p>'
    + '<p class="text-danger"><strong>29.12.2026   графіки погодинних відключень не застосовуються.</strong></p>'
    + '<p class="text-danger">30.12.2026 обмеження лише у &laquo;Ковельському&raquo; районі області.</p>';
  const html = `${page(above)}<p class="text-danger">Вкажіть населений пункт, щоб знайти свою чергу.</p>`;
  assert.deepEqual(noticesOf(html), [
    '29.12.2026 графіки погодинних відключень не застосовуються.',
    '30.12.2026 обмеження лише у «Ковельському» районі області.'
  ]);
});

test('the last day a notice names, in Kyiv', () => {
  assert.equal(lastDayOf(NOTICE), Date.parse('2026-12-27T22:00:00Z') / 1000);
  assert.equal(lastDayOf('28.12.2026 та 29.12.2026 обмеження лише у двох районах'), Date.parse('2026-12-28T22:00:00Z') / 1000);
  assert.equal(lastDayOf('1.07.2026 обмежень немає'), Date.parse('2026-06-30T21:00:00Z') / 1000, 'summer time');
  assert.equal(lastDayOf('Постанова №416 від 24.03.2026, оновлено 31.13.2026'), Date.parse('2026-03-23T22:00:00Z') / 1000, 'a date that is no date is passed over');
  assert.equal(lastDayOf('Сьогодні обмеження лише у двох районах'), null);
});

test('a notice is an item of the feed: the operator\'s words, the page they stand on, the moment it was first seen', () => {
  const [item, ...rest] = feedOf([NOTICE], { now: EVENING });
  assert.deepEqual(rest, []);
  assert.equal(item.id, idOf(NOTICE));
  assert.match(item.id, /^volyn-site\/[0-9a-f]{12}$/u);
  assert.equal(item.at, EVENING.toISOString());
  assert.equal(item.title, '28.12.2026 будуть застосовуватись заходи обмеження споживання лише у Камінь-Каширському та Ковельському…');
  assert.equal(item.excerpt, 'районах Волинської області (для інших районів області без обмежень).');
  assert.equal(item.url, ADDRESS);
});

test('a notice keeps the date it has in the served feed, and the same words are the same notice', () => {
  const served = feedOf([NOTICE], { now: new Date('2026-12-28T08:10:00Z') });
  const [item] = feedOf([NOTICE.toUpperCase().replace(' ', '  ')], { now: EVENING, served });
  assert.equal(item.id, served[0].id);
  assert.equal(item.at, '2026-12-28T08:10:00.000Z');
  // A date ahead of the clock is not kept.
  const [ahead] = feedOf([NOTICE], { now: EVENING, served: [{ id: idOf(NOTICE), at: '2026-12-29T08:00:00.000Z' }] });
  assert.equal(ahead.at, EVENING.toISOString());
  // Other districts are another notice.
  assert.notEqual(idOf(NOTICE.replace('Ковельському', 'Луцькому')), idOf(NOTICE));
});

test('a notice is over when its day is: left on the page past midnight, it leaves the feed', () => {
  assert.equal(feedOf([NOTICE], { now: new Date('2026-12-28T21:59:00Z') }).length, 1, '23:59 in Kyiv');
  assert.equal(feedOf([NOTICE], { now: new Date('2026-12-28T22:01:00Z') }).length, 0, '00:01 in Kyiv');
  // A notice that names no day stands while the page has it.
  assert.equal(feedOf(['Сьогодні обмеження діють лише у двох районах області.'], { now: new Date('2027-01-05T10:00:00Z') }).length, 1);
});

test('a newer notice stands first; the same one twice is one', () => {
  const morning = new Date('2026-12-28T08:10:00Z');
  const served = feedOf([NOTICE], { now: morning });
  const other = '28.12.2026 з 18:00 обмеження скасовано для всієї області.';
  const items = feedOf([NOTICE, other, NOTICE], { now: EVENING, served });
  assert.deepEqual(items.map((item) => item.id), [idOf(other), idOf(NOTICE)]);
});

test('the page is asked in the first minutes of each quarter of an hour', () => {
  const at = (minute) => isDue(new Date(Date.UTC(2026, 11, 28, 19, minute)));
  assert.deepEqual([0, 5, 6, 14, 15, 20, 21, 30, 44, 45, 50, 51, 59].map(at), [true, true, false, false, true, true, false, true, false, true, true, false, false]);
});

const out = () => mkdtemp(join(tmpdir(), 'volyn-notice-'));
const fileIn = async (dir) => JSON.parse(await readFile(join(dir, 'news-volyn.json'), 'utf8'));

test('published: the first notice makes the feed, and a region that never had one gets no file', async () => {
  const quiet = await out();
  const none = await publishVolynNews({ outDir: quiet, now: EVENING, read: async () => page(''), readServed: async () => null });
  assert.deepEqual(none, { written: false, asked: true, failed: false, changed: false });
  assert.deepEqual(await readdir(quiet), []);

  const dir = await out();
  const first = await publishVolynNews({ outDir: dir, now: EVENING, read: async () => PAGE, readServed: async () => null });
  assert.deepEqual(first, { written: true, asked: true, failed: false, changed: true });
  const { items } = await fileIn(dir);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, idOf(NOTICE));
});

test('published: between the askings, and when the page cannot be read, the served feed is put back as it is', async () => {
  const servedText = JSON.stringify({ items: feedOf([NOTICE], { now: new Date('2026-12-28T08:10:00Z') }) });
  const between = await out();
  let asked = 0;
  const kept = await publishVolynNews({ outDir: between, now: EVENING, ask: false, read: async () => { asked++; return PAGE; }, readServed: async () => servedText });
  assert.deepEqual(kept, { written: true, asked: false, failed: false, changed: false });
  assert.equal(asked, 0);
  assert.equal(await readFile(join(between, 'news-volyn.json'), 'utf8'), servedText);

  const down = await out();
  const failed = await publishVolynNews({ outDir: down, now: EVENING, read: async () => { throw new Error('HTTP 403'); }, readServed: async () => servedText });
  assert.deepEqual(failed, { written: true, asked: true, failed: true, changed: false });
  assert.equal(await readFile(join(down, 'news-volyn.json'), 'utf8'), servedText);

  // A block page answers 200 and has no frame: the feed is kept, not emptied.
  const blocked = await out();
  const block = await publishVolynNews({ outDir: blocked, now: EVENING, read: async () => '<html><body>Access denied</body></html>', readServed: async () => servedText });
  assert.equal(block.failed, true);
  assert.equal(await readFile(join(blocked, 'news-volyn.json'), 'utf8'), servedText);

  // Neither a feed nor a page: nothing to write.
  const nothing = await out();
  const empty = await publishVolynNews({ outDir: nothing, now: EVENING, read: async () => { throw new Error('timeout'); }, readServed: async () => null });
  assert.deepEqual(empty, { written: false, asked: true, failed: true, changed: false });
});

test('published: the same notice read again changes nothing; taken down, it leaves an empty feed', async () => {
  const servedText = JSON.stringify({ items: feedOf([NOTICE], { now: new Date('2026-12-28T08:10:00Z') }) });
  const same = await out();
  const again = await publishVolynNews({ outDir: same, now: EVENING, read: async () => PAGE, readServed: async () => servedText });
  assert.deepEqual(again, { written: true, asked: true, failed: false, changed: false });
  assert.equal(await readFile(join(same, 'news-volyn.json'), 'utf8'), servedText);

  const gone = await out();
  const down = await publishVolynNews({ outDir: gone, now: EVENING, read: async () => page(''), readServed: async () => servedText });
  assert.equal(down.changed, true);
  assert.deepEqual(await fileIn(gone), { items: [] });

  // And an empty feed with nothing new on the page stays as it is.
  const still = await out();
  const quiet = await publishVolynNews({ outDir: still, now: EVENING, read: async () => page(''), readServed: async () => '{"items":[]}' });
  assert.deepEqual(quiet, { written: true, asked: true, failed: false, changed: false });
});

test('the alert for those who asked: the first feed is taken as seen, the next notice is announced by its headline', () => {
  const first = feedOf([NOTICE], { now: EVENING });
  const adopted = decide({ region: 'volyn', items: first, ledger: emptyPostsLedger(), now: EVENING });
  assert.equal(adopted.action, 'adopt');
  const ledger = { v: 1, regions: { volyn: adopted.entry } };
  const morning = new Date('2026-12-29T07:30:00Z');
  const next = '29.12.2026 будуть застосовуватись заходи обмеження споживання лише у Ковельському районі Волинської області.';
  const sent = decide({ region: 'volyn', items: feedOf([next], { now: morning, served: first }), ledger, now: morning });
  assert.equal(sent.action, 'send');
  assert.equal(sent.post.title, '29.12.2026 будуть застосовуватись заходи обмеження споживання лише у Ковельському районі Волинської області.');
});
