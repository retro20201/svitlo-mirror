import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bannerItems, feedOf, headlineOf, isAboutPower, plainOf, publishNews, repairsOf, updateOf, NEWS_SOURCES } from './lib/operator-posts.mjs';

const NOW = new Date('2026-11-05T18:00:00Z');
const post = (id, postedAt, text) => ({ id, postedAt, text });

// Posts as the channels wrote them on 3–5 November 2026 (shortened), so the filters meet the real shapes.
const KHARKIV = [
  post(2303, '2026-11-03T11:10:00+00:00', '💡У жовтні фахівці українських енергетичних підприємств відновили електропостачання для майже 10 млн споживачів, які залишилися без світла внаслідок атак. Дякуємо енергетикам!'),
  post(2305, '2026-11-03T11:53:00+00:00', '🍂🔥 Опалювальний сезон без пожеж: про що варто пам’ятати? З настанням холодів та в умовах ворожих атак на енергетичну інфраструктуру зростає навантаження на мережі.'),
  post(2308, '2026-11-04T13:14:00+00:00', '🕯🇺🇦 У рідному Краснокутську відкрили меморіальну дошку захиснику Сергію Линнику. У Краснокутську відбулося відкриття меморіальної дошки.'),
  post(2314, '2026-11-04T19:12:00+00:00', '‼️ За вказівкою НЕК "Укренерго" у зв\'язку зі складною ситуацією в Об’єднаній енергосистемі, яка склалася через ворожі обстріли, на Харківщині застосовано графіки аварійних відключень.\n\nСлідкуйте за повідомленнями.')
];

test('only what is about the power is news; memorials and fire-safety leaflets are not', () => {
  const items = feedOf(KHARKIV, { channel: 'kharkivenergy', now: NOW });
  assert.deepEqual(items.map((item) => item.url), [
    'https://t.me/kharkivenergy/2314',
    'https://t.me/kharkivenergy/2303'
  ]);
});

test('newest first, each with a headline, a short excerpt and the post\'s own address', () => {
  const [first] = feedOf(KHARKIV, { channel: 'kharkivenergy', now: NOW });
  assert.equal(first.id, 'kharkivenergy/2314');
  assert.equal(first.at, '2026-11-04T19:12:00.000Z');
  assert.ok(first.title.startsWith('За вказівкою НЕК'), first.title);
  assert.ok(first.title.length <= 111);
  assert.ok(first.excerpt.length <= 221);
  assert.ok(!/^[‼️\s]/u.test(first.title));
});

test('nothing of the operator\'s text beyond a headline and a couple of lines is kept', () => {
  const long = post(1, '2026-11-05T10:00:00+00:00', `Шановні споживачі! ${'Енергетики працюють над відновленням електропостачання. '.repeat(40)}`);
  const [item] = feedOf([long], { channel: 'SumyEnergo', now: NOW });
  assert.ok(item.title.length + item.excerpt.length < 340, `${item.title.length + item.excerpt.length}`);
  assert.ok(item.excerpt.endsWith('…'));
});

test('a day\'s table is the schedule\'s business, not a headline', () => {
  const table = post(7, '2026-11-05T06:00:00+00:00', [
    'Години відсутності електропостачання на 5 листопада', '1.1: 00:00-04:00', '1.2: 04:00-08:00', '2.1: 08:00-12:00',
    '2.2: 12:00-16:00', '3.1: 16:00-20:00', '3.2: 20:00-24:00'].join('\n'));
  assert.deepEqual(feedOf([table], { channel: 'x', now: NOW }), []);
});

test('posts older than a week, and posts from the future, are left out', () => {
  const old = post(1, '2026-10-20T10:00:00+00:00', 'Шановні споживачі! Графіки відключень на завтра не змінюються.');
  const future = post(2, '2026-11-09T10:00:00+00:00', 'Шановні споживачі! Графіки відключень на завтра не змінюються.');
  assert.deepEqual(feedOf([old, future], { channel: 'x', now: NOW }), []);
});

test('ДТЕК\'s one channel is told apart by the place a post opens with', () => {
  const dtek = [
    post(4785, '2026-11-05T07:29:00+00:00', '‼️Київ: за командою Укренерго в частині Святошинського, Шевченківського та Подільського районів застосовані екстрені відключення. Нагадаємо, під час екстрених відключень графіки не діють.'),
    post(4786, '2026-11-05T08:46:00+00:00', '‼️Київська область: за командою Укренерго також запроваджені екстрені відключення. Нагадаємо, під час екстрених відключень графіки не діють.'),
    post(4787, '2026-11-05T15:32:00+00:00', '‼️Дніпро: за розпорядженням Укренерго в місті застосовані екстрені відключення. Нагадаємо, під час екстрених відключень графіки не діють.'),
    post(4781, '2026-11-05T06:42:00+00:00', '‼️Одещина: графіки відключень на 5 листопада ▪️У разі змін повідомимо в нашому Telegram-каналі. ‼️Підписуйтеся та поділіться каналом.')
  ];
  const of = (region) => {
    const source = NEWS_SOURCES.find((candidate) => candidate.region === region);
    return feedOf(dtek, { channel: source.channel, opens: source.opens, now: NOW }).map((item) => item.url);
  };
  assert.deepEqual(of('kyiv'), ['https://t.me/dtek_ua/4785']);
  assert.deepEqual(of('kyiv-region'), ['https://t.me/dtek_ua/4786']);
  assert.deepEqual(of('dnipro'), ['https://t.me/dtek_ua/4787']);
  assert.deepEqual(of('odesa'), ['https://t.me/dtek_ua/4781']);
});

test('the place is not repeated in the headline of a ДТЕК post', () => {
  const source = NEWS_SOURCES.find((candidate) => candidate.region === 'kyiv');
  const [item] = feedOf([post(1, '2026-11-05T07:29:00+00:00', '‼️Київ: екстрені відключення в частині районів, за командою Укренерго.')], { channel: 'dtek_ua', opens: source.opens, now: NOW });
  assert.ok(item.title.startsWith('екстрені відключення') || item.title.startsWith('Екстрені'), item.title);
});

test('calls to subscribe and bare links are not text', () => {
  assert.equal(plainOf('‼️Одещина: графіки на 5 листопада\n▪️У разі змін повідомимо в нашому Telegram-каналі.\n‼️Підписуйтеся та поділіться каналом\nhttps://t.me/dtek_ua'), 'Одещина: графіки на 5 листопада');
  assert.equal(isAboutPower('Відкрили меморіальну дошку. Електропостачання не порушено.'), false);
});

test('a headline is the first sentence, cut at a word when it runs on', () => {
  assert.deepEqual(headlineOf('Світло повернулося. Енергетики завершили ремонт.'), { title: 'Світло повернулося.', excerpt: 'Енергетики завершили ремонт.' });
  const { title } = headlineOf(`Енергетики ${'відновлюють електропостачання '.repeat(10)}`);
  assert.ok(title.endsWith('…') && title.length <= 111 && !title.includes('  '), title);
});

test('publishing writes a file per region, only when it changed, and keeps the old one when a channel is down', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-'));
  const sources = [{ region: 'kharkiv', channel: 'kharkivenergy' }, { region: 'sumy', channel: 'SumyEnergo' }];
  const reads = [];
  const read = async (channel) => {
    reads.push(channel);
    if (channel === 'SumyEnergo') throw new Error('timeout');
    return KHARKIV;
  };
  await writeFile(join(dir, 'news-sumy.json'), '{"items":[{"id":"kept"}]}');

  const first = await publishNews({ outDir: dir, now: NOW, read, sources });
  assert.deepEqual(first, { written: 1, failed: 1, regions: 2 });
  assert.equal(JSON.parse(await readFile(join(dir, 'news-kharkiv.json'), 'utf8')).items.length, 2);
  assert.equal(await readFile(join(dir, 'news-sumy.json'), 'utf8'), '{"items":[{"id":"kept"}]}');

  const again = await publishNews({ outDir: dir, now: NOW, read, sources });
  assert.equal(again.written, 0);
});

test('a channel shared by four regions is read once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-'));
  const reads = [];
  await publishNews({ outDir: dir, now: NOW, read: async (channel) => { reads.push(channel); return []; }, sources: NEWS_SOURCES.filter((source) => source.channel === 'dtek_ua') });
  assert.deepEqual(reads, ['dtek_ua']);
});

// Post 4787 of dtek_ua on 5 November 2026: an emergency order, edited the same evening with a line at the very end.
const CANCELLED = '‼️Дніпро: за розпорядженням Укренерго в місті застосовані екстрені відключення\n\nНагадаємо, під час екстрених відключень графіки не діють. \n\n▪️В разі змін будемо вас інформувати у нашому телеграм-каналі.\n\n‼️Підписуйтесь та поділіться з родичами і друзями.\n\nUPD: екстрені відключення скасовано';

test('a post corrected in place leads with its correction, not with the order it cancels', () => {
  assert.equal(updateOf(CANCELLED), 'екстрені відключення скасовано');
  const source = NEWS_SOURCES.find((candidate) => candidate.region === 'dnipro');
  const [item] = feedOf([post(4787, '2026-11-05T15:32:33+00:00', CANCELLED)], { channel: 'dtek_ua', opens: source.opens, now: NOW });
  assert.equal(item.title, 'Екстрені відключення скасовано');
  assert.ok(item.excerpt.startsWith('За розпорядженням Укренерго'), item.excerpt);
});

test('a paragraph the operator left without a full stop does not run into the next one', () => {
  const [item] = feedOf([post(4796, '2026-11-05T15:00:00+00:00', '‼️Київ: за командою Укренерго запроваджені екстрені відключення\n\nНагадаємо, під час екстрених відключень графіки не діють.')], {
    channel: 'dtek_ua', opens: NEWS_SOURCES.find((candidate) => candidate.region === 'kyiv').opens, now: NOW
  });
  assert.equal(item.title, 'За командою Укренерго запроваджені екстрені відключення.');
  assert.equal(item.excerpt, 'Нагадаємо, під час екстрених відключень графіки не діють.');
  // A line that ends in a colon or a comma goes on into the next, and a line already ending in a full stop is left alone.
  assert.equal(plainOf('Графіки на завтра:\nне змінюються, як і раніше.\nДякуємо за розуміння.'), 'Графіки на завтра: не змінюються, як і раніше. Дякуємо за розуміння.');
});

test('Хмельницькобленерго: its warning that the queues may not match is news, its day tables are not', () => {
  // The channel on 20 листопада 2026 (tables shortened to six rows).
  const table = (head) => `${head}\nГодини відсутності електроенергії:\n${['1.1 – 08:00-12:00', '1.2 – 08:00-12:00', '2.1 – 11:00-15:00',
    '2.2 – 11:00-15:00; 19:00-22:00', '3.1 – 14:00-18:00', '3.2 – 14:00-18:00'].map((row) => `Підчерга ${row}.`).join('\n')}`;
  const posts = [
    post(1912, '2026-11-20T08:27:00+00:00', table('За розпорядженням НЕК «Укренерго» знову оновлено графік погодинних відключень (ГПВ) на 20 листопада (оновлено з 10:30).')),
    post(1914, '2026-11-20T11:37:00+00:00', '⚠️ Увага! Черги ГПВ можуть не збігатися через задіяння резервних схем живлення\n\n'
      + 'У зв’язку з тим, що в області частково задіяні резервні схеми живлення, ваша фактична черга погодинних відключень (ГПВ) може не '
      + 'збігатися з тією, яка була визначена раніше.\n\nПеревірити актуальну чергу в розрізі вашої квартири (особового рахунку) можна у '
      + 'наших офіційних чат-ботах у Viber або Telegram. 🤖'),
    post(1915, '2026-11-20T18:48:00+00:00', table('За розпорядженням НЕК «Укренерго» 21.11.2026 р. на Хмельниччині будуть застосовані графіки погодинних відключень (ГПВ).'))
  ];
  const source = NEWS_SOURCES.find((candidate) => candidate.region === 'khmelnytskyi');
  assert.equal(source.channel, 'khmelnytskoblenergo');
  const items = feedOf(posts, { channel: source.channel, now: new Date('2026-11-20T19:10:00Z') });
  assert.deepEqual(items.map((item) => item.url), ['https://t.me/khmelnytskoblenergo/1914']);
  assert.equal(items[0].title, 'Черги ГПВ можуть не збігатися через задіяння резервних схем живлення.');
  assert.ok(items[0].excerpt.startsWith('У зв’язку з тим, що в області частково задіяні резервні схеми живлення'), items[0].excerpt);
});

test('a post with no correction is unchanged, and a bare «UPD» with nothing after it is not one', () => {
  assert.equal(updateOf('Шановні споживачі! Графіки на завтра не змінюються.'), null);
  assert.equal(updateOf('Графіки змінено.\nUPD: ок'), null);
});

// ДТЕК's banner over Одещина's schedule as its site carried it (`attention.text`) on the afternoon of 29 листопада 2026 and the
// morning of 25 листопада: the two ways it words a repair, among the lines it always has.
const BANNER_30 = 'За наказом НЕК Укренерго сьогодні діють стабілізаційні відключення електроенергії.\nБудь ласка, розумно споживайте електроенергію — це допоможе зменшити навантаження на мережу та уникнути екстрених відключень.\n30 листопада з 08:00 до 18:00 для проведення планових ремонтів у частині Ізмаїльського та Одеського районів області, зокрема Пересипського району міста Одеси, буде відсутнє світло. Терміни можуть бути подовжені через тривогу.';
const BANNER_25 = 'Фіксуються відключення у частині Одеського району. Наші фахівці вже працюють, щоб якнайшвидше повернути світло в кожну оселю.\n25 листопада з 08:00 до 20:00 енергетики ДТЕК Одеські електромережі виконають невідкладні ремонти обладнання. У цей час для безпеки робіт світло буде відсутнє в частині Пересипського району Одеси. У разі оголошення повітряної тривоги терміни можуть бути подовжені.';
const EVENING_29 = new Date('2026-11-29T16:50:00Z');
const ODESA_SITE = 'https://www.dtek-oem.com.ua/ua/shutdowns';

test('a repair ДТЕК announces in its banner is read with its day and hours, in both of its wordings', () => {
  const [planned] = repairsOf(BANNER_30, { now: EVENING_29 });
  assert.deepEqual({ day: planned.day, from: planned.from, to: planned.to }, { day: '2026-11-30', from: '0800', to: '1800' });
  assert.ok(planned.text.startsWith('30 листопада з 08:00 до 18:00') && planned.text.includes('Пересипського району'), planned.text);
  assert.equal(repairsOf(BANNER_30, { now: EVENING_29 }).length, 1);

  const [urgent] = repairsOf(BANNER_25, { now: new Date('2026-11-25T05:00:00Z') });
  assert.deepEqual({ day: urgent.day, from: urgent.from, to: urgent.to }, { day: '2026-11-25', from: '0800', to: '2000' });
});

test('the banner\'s other lines are not repairs: an accident by district, the order of the day, a request to save power', () => {
  for (const line of [
    'Фіксуються відключення у частині Подільського району. Наші фахівці вже працюють, щоб якнайшвидше повернути світло в кожну оселю.',
    'За наказом НЕК Укренерго сьогодні з 07:30 до 24:00 діють стабілізаційні відключення електроенергії.',
    'Через атаку ворога зникло світло в частині Одеського, Приморського та Пересипського районів Одеси. Наші фахівці вже працюють.',
    // A day and hours with no repair is the schedule's business; a repair with no hours is not a notice anyone can plan by.
    '30 листопада з 08:00 до 18:00 діють стабілізаційні відключення електроенергії.',
    'Енергетики виконують ремонти обладнання, світло буде відсутнє в частині Ізмаїльського району.',
    ''
  ]) assert.deepEqual(repairsOf(line, { now: EVENING_29 }), [], line);
  assert.deepEqual(repairsOf(null, { now: EVENING_29 }), []);
});

test('a repair is news until its day is over by the Kyiv clock, and a banner left standing after it says nothing', () => {
  assert.equal(repairsOf(BANNER_30, { now: new Date('2026-11-30T21:59:00Z') }).length, 1);
  assert.equal(repairsOf(BANNER_30, { now: new Date('2026-11-30T22:01:00Z') }).length, 0);
  assert.equal(repairsOf(BANNER_25, { now: EVENING_29 }).length, 0);
});

test('the banner gives no year: a January day read in December is next year\'s, and a day months away is not meant', () => {
  const january = '2 січня з 09:00 до 17:00 для проведення планових ремонтів у частині Одеського району буде відсутнє світло.';
  assert.equal(repairsOf(january, { now: new Date('2026-12-30T10:00:00Z') })[0].day, '2027-01-02');
  assert.deepEqual(repairsOf(january, { now: new Date('2026-11-29T10:00:00Z') }), []);
  assert.deepEqual(repairsOf('31 листопада з 09:00 до 17:00 планові ремонти, світло буде відсутнє.', { now: EVENING_29 }), []);
});

test('a repair becomes an item of the feed: its own words as headline and excerpt, the operator\'s page as its address', () => {
  const [item] = bannerItems(BANNER_30, { region: 'odesa', site: ODESA_SITE, now: EVENING_29 });
  assert.equal(item.id, 'dtek-site/odesa/2026-11-30/0800-1800');
  assert.equal(item.at, EVENING_29.toISOString());
  assert.equal(item.url, ODESA_SITE);
  assert.ok(item.title.startsWith('30 листопада з 08:00 до 18:00 для проведення планових ремонтів') && item.title.length <= 111, item.title);
  assert.ok(item.excerpt.includes('Пересипського району міста Одеси'), item.excerpt);
});

test('an item keeps the date it has in the feed being served, reworded or not; other hours are another notice', () => {
  const served = [{ id: 'dtek-site/odesa/2026-11-30/0800-1800', at: '2026-11-29T14:56:00.000Z' }];
  const later = new Date('2026-11-29T19:00:00Z');
  assert.equal(bannerItems(BANNER_30, { region: 'odesa', site: ODESA_SITE, now: later, served })[0].at, '2026-11-29T14:56:00.000Z');
  const reworded = BANNER_30.replace('Терміни можуть бути подовжені через тривогу.', 'У разі тривоги терміни можуть бути подовжені.');
  assert.equal(bannerItems(reworded, { region: 'odesa', site: ODESA_SITE, now: later, served })[0].at, '2026-11-29T14:56:00.000Z');
  const [moved] = bannerItems(BANNER_30.replace('до 18:00', 'до 20:00'), { region: 'odesa', site: ODESA_SITE, now: later, served });
  assert.equal(moved.id, 'dtek-site/odesa/2026-11-30/0800-2000');
  assert.equal(moved.at, later.toISOString());
  // Two repairs with the same day and hours are two items.
  const twice = bannerItems(`${BANNER_30}\n${BANNER_30.replace('Ізмаїльського', 'Болградського')}`, { region: 'odesa', site: ODESA_SITE, now: later });
  assert.equal(new Set(twice.map((entry) => entry.id)).size, 2);
});

const DTEK_ODESA = [{ region: 'odesa', channel: 'dtek_ua', opens: NEWS_SOURCES.find((source) => source.region === 'odesa').opens, banner: true }];
const ODESA_POST = post(4908, '2026-11-28T11:06:02+00:00', '‼️ Одещина: під час повітряної тривоги сталися відключення світла в Одеському районі, зокрема в Пересипському районі Одеси.\n\nМожливі перебої в роботі об’єктів критичної інфраструктури.');

test('publishing puts the banner\'s repair among the region\'s posts, newest first, and asks the served feed only then', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-'));
  const sites = new Map([['odesa', ODESA_SITE]]);
  const asked = [];
  const readServed = async (region) => { asked.push(region); return null; };
  const read = async () => [ODESA_POST];

  // No banner in the tree: the channel's posts alone, and nobody is asked.
  await publishNews({ outDir: dir, now: EVENING_29, read, sources: DTEK_ODESA, sites, readServed });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'news-odesa.json'), 'utf8')).items.map((item) => item.id), ['dtek_ua/4908']);
  assert.deepEqual(asked, []);

  await writeFile(join(dir, 'odesa.json'), JSON.stringify({ regionId: 'odesa', attention: { text: BANNER_30 } }));
  const result = await publishNews({ outDir: dir, now: EVENING_29, read, sources: DTEK_ODESA, sites, readServed });
  assert.deepEqual(result, { written: 1, failed: 0, regions: 1 });
  const items = JSON.parse(await readFile(join(dir, 'news-odesa.json'), 'utf8')).items;
  assert.deepEqual(items.map((item) => item.id), ['dtek-site/odesa/2026-11-30/0800-1800', 'dtek_ua/4908']);
  assert.deepEqual(Object.keys(items[0]), Object.keys(items[1]));
  assert.deepEqual(asked, ['odesa']);

  // A region not told where its banner stands, or not marked as having one, is read as before.
  await publishNews({ outDir: dir, now: EVENING_29, read, sources: DTEK_ODESA, readServed });
  assert.equal(JSON.parse(await readFile(join(dir, 'news-odesa.json'), 'utf8')).items.length, 1);
});

test('when the served feed cannot be asked the feed is left as it is: a notice is neither dropped nor dated anew', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-'));
  await writeFile(join(dir, 'odesa.json'), JSON.stringify({ attention: { text: BANNER_30 } }));
  await writeFile(join(dir, 'news-odesa.json'), '{"items":[{"id":"kept"}]}');
  const result = await publishNews({
    outDir: dir, now: EVENING_29, read: async () => [ODESA_POST], sources: DTEK_ODESA, sites: new Map([['odesa', ODESA_SITE]]),
    readServed: async () => { throw new Error('HTTP 503'); }
  });
  assert.deepEqual(result, { written: 0, failed: 1, regions: 1 });
  assert.equal(await readFile(join(dir, 'news-odesa.json'), 'utf8'), '{"items":[{"id":"kept"}]}');
});

test('a broken region file is a region without a banner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'news-'));
  await writeFile(join(dir, 'odesa.json'), '{"attention":');
  const result = await publishNews({
    outDir: dir, now: EVENING_29, read: async () => [ODESA_POST], sources: DTEK_ODESA, sites: new Map([['odesa', ODESA_SITE]]),
    readServed: async () => { throw new Error('not to be asked'); }
  });
  assert.deepEqual(result, { written: 1, failed: 0, regions: 1 });
});
