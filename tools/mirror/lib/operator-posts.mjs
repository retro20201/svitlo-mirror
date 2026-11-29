import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pageOf } from './dtek-emergency.mjs';
import { kyivDayStart, kyivTomorrowStart } from './canonical.mjs';
import { USER_AGENT } from './http.mjs';

/**
 * «Новини оператора»: what the operators say on their own public Telegram channels about the light, per region, as a short
 * excerpt and a link back to the post — `v1/news-<region>.json`.
 *
 * Not a copy of anyone's text: the first sentence as a headline, a couple of lines after it, and the post's own address, so a
 * reader who wants the rest opens it where the operator wrote it. The channel is the operator speaking to its customers; the
 * page it is read from is the one lib/telegram.mjs describes, and this asks it for nothing the schedules and the emergency
 * notices have not already asked for (`pageOf` keeps a page for a minute).
 *
 * Only what is about the power: the same channels carry memorial plaques, fire-safety leaflets and the ministry's explainers,
 * and a feed of those under «Світло» would be noise. A post that is a day's table is left to the schedule, which shows it better.
 */

/**
 * Regions with a channel of their own, and ДТЕК's one channel shared by four: there a post is told apart by the place it opens
 * with («Київщина: …», «Одещина: …»), the way lib/dtek-emergency.mjs reads them.
 */
export const NEWS_SOURCES = [
  { region: 'kharkiv', channel: 'kharkivenergy' },
  { region: 'chernihiv', channel: 'chernigivoblenergo' },
  { region: 'cherkasy', channel: 'pat_cherkasyoblenergo' },
  { region: 'zaporizhzhia', channel: 'Zaporizhzhyaoblenergo_news' },
  { region: 'sumy', channel: 'SumyEnergo' },
  { region: 'zakarpattia', channel: 'zakarpatenergyofficial' },
  { region: 'zhytomyr', channel: 'ztoe_ua' },
  // The channel its hours are read from (sources/khmelnytskyi.mjs). On 20 листопада 2026 it warned that «ваша фактична черга ГПВ може
  // не збігатися з тією, яка була визначена раніше» — and a person with light through the hours of their queue heard it from nobody.
  { region: 'khmelnytskyi', channel: 'khmelnytskoblenergo' },
  { region: 'cek', channel: 'cek_info' },
  // `banner`: the region's file carries ДТЕК's own banner over the schedule, and its dated repairs are news too (`repairsOf`).
  { region: 'kyiv', channel: 'dtek_ua', opens: /^Київ(?![а-яіїєґ'’])/iu, banner: true },
  { region: 'kyiv-region', channel: 'dtek_ua', opens: /^(?:Київщин|Київськ(?:а|ої)\s+област)/iu, banner: true },
  { region: 'dnipro', channel: 'dtek_ua', opens: /^(?:Дніпро(?![а-яіїєґ'’])|Дніпропетровщин|Дніпровськ)/iu, banner: true },
  { region: 'odesa', channel: 'dtek_ua', opens: /^Оде(?:щин|са(?![а-яіїєґ'’]))/iu, banner: true }
];

export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ITEMS = 12;
export const TITLE_CHARS = 110;
export const EXCERPT_CHARS = 220;

/** About the power: the words an operator uses for it. «Енергетик» and «ремонт» are not among them — a memorial to a lineman has both. */
const ABOUT_POWER = /відключен|електропостачан|знеструм|графік|ГПВ|ГАВ|аварі|Укренерго|енергосистем|світл[оау]\b/iu;
/** Not the power, whatever else the post says: a memorial or a farewell anywhere in it… */
const NOT_POWER = /меморіальн|вшанув|прощання|загинув|народився/iu;
/** …and a fire-safety leaflet, which says so in its first words (an outage caused by a fire says it later). */
const NOT_POWER_HEAD = /пожеж|привітаємо|вітаємо/iu;
/** A day's table: a post with this many queue rows is the schedule, not news. */
const QUEUE_ROW = /^\s*(?:[^\p{L}\p{N}\s]+\s*)?(?:(?:під)?черг[аи]\s+)?[1-6]\.[12]\b/iu;
const TABLE_ROWS = 4;
/**
 * The tail every one of these posts ends with («▪️У разі змін повідомимо в нашому Telegram-каналі. ‼️Підписуйтеся та поділіться
 * каналом»). The page flattens a post to one line, so it is cut where it begins, not dropped by line.
 */
const TAIL = /[\s▪•‼️❗]*(?:у разі змін повідомимо|в разі змін будемо|підписуйтес|підписуйся|поділіться)/iu;
/** A greeting is not a headline: «Шановні споживачі електроенергії!». */
const GREETING = /^(?:шановн[іа][^.!?]{0,60}[!.]|увага[!.])\s*/iu;
const BARE_LINK = /^https?:\/\/\S+$/u;

const WORD_BREAK = /\s+\S*$/u;
/**
 * «UPD: екстрені відключення скасовано» — the operator edits it into the END of the post it is correcting, after the tail that
 * plainOf cuts at. It is the latest word on the post, so it is read first and said first.
 */
const UPDATE = /(?:^|\n)\s*(?:UPD|UPDATE|ОНОВЛЕНО|ОНОВЛЕННЯ)\s*[:\-–—]\s*(.+)$/imu;

/** The operator's own correction at the end of a post, or null. */
export function updateOf(text) {
  const found = String(text ?? '').match(UPDATE);
  const note = found ? found[1].replace(/https?:\/\/\S+/gu, '').replace(/\s+/gu, ' ').trim() : '';
  return note.length >= 8 ? note : null;
}

/** The text without its leading emoji, its calls to subscribe, its links, and its line breaks. */
export function plainOf(text) {
  const lines = String(text ?? '').split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter((line) => line && !BARE_LINK.test(line));
  // The tail is cut by lines first, so the paragraph before it is the last one and is left as the operator wrote it.
  const tailLine = lines.findIndex((line) => TAIL.test(line));
  const paragraphs = tailLine > 0 && lines.slice(0, tailLine).join(' ').length > 20 ? lines.slice(0, tailLine) : lines;
  // A paragraph the operator ended without a full stop is still a sentence: joined bare, «…екстрені відключення» and «Нагадаємо, …»
  // read as one headline.
  const joined = paragraphs.map((line, index) => (index < paragraphs.length - 1 && /[\p{L}\p{N}»”")\]]$/u.test(line) ? `${line}.` : line)).join(' ');
  const tail = joined.search(TAIL);
  const body = tail > 20 ? joined.slice(0, tail) : joined;
  const plain = body.replace(/^[^\p{L}\p{N}«"]+/u, '').replace(/https?:\/\/\S+/gu, '').replace(/\s+/gu, ' ').trim();
  const greeted = plain.replace(GREETING, '');
  return greeted.length >= 25 ? greeted : plain;
}

const capital = (text) => text.replace(/^\p{L}/u, (letter) => letter.toUpperCase());

export function cut(text, limit) {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const whole = head.replace(WORD_BREAK, '');
  return `${(whole.length > limit / 2 ? whole : head).replace(/[\s,;:–—-]+$/u, '')}…`;
}

/** First sentence as the headline, the next lines as the excerpt. */
export function headlineOf(plain) {
  const end = plain.slice(0, TITLE_CHARS + 40).search(/[.!?](?:\s|$)/u);
  const first = end >= 0 && end < TITLE_CHARS + 30 ? plain.slice(0, end + 1) : plain;
  const title = capital(cut(first, TITLE_CHARS));
  const rest = plain.slice(title.endsWith('…') ? title.length - 1 : first.length).replace(/^[^\p{L}\p{N}«"]+/u, '').trim();
  return { title, excerpt: rest ? cut(rest, EXCERPT_CHARS) : '' };
}

export function isAboutPower(text) {
  const plain = String(text ?? '');
  if (NOT_POWER.test(plain) || NOT_POWER_HEAD.test(plain.slice(0, 120))) return false;
  if (plain.split(/\r?\n/u).filter((line) => QUEUE_ROW.test(line)).length >= TABLE_ROWS) return false;
  return ABOUT_POWER.test(plain);
}

/**
 * One channel's posts → the feed of a region.
 *
 * @param {Array<{id:number, postedAt:string, text:string}>} posts
 * @param {{ channel: string, opens?: RegExp, now?: Date }} options
 */
export function feedOf(posts, { channel, opens = null, now = new Date() } = {}) {
  const since = now.getTime() - MAX_AGE_MS;
  const items = [];
  for (const post of posts) {
    const at = Date.parse(post.postedAt);
    if (!(at >= since && at <= now.getTime() + 5 * 60 * 1000)) continue;
    if (!isAboutPower(post.text)) continue;
    const plain = plainOf(post.text);
    if (opens && !opens.test(plain.slice(0, 40))) continue;
    if (plain.length < 25) continue;
    const said = headlineOf(opens ? plain.replace(/^[^:]{1,40}:\s*/u, (head) => (opens.test(head) ? '' : head)) : plain);
    // A post corrected in place leads with its correction; what it first said follows as the excerpt.
    const update = updateOf(post.text);
    const title = update ? capital(cut(update, TITLE_CHARS)) : said.title;
    const excerpt = update ? cut(`${said.title} ${said.excerpt}`.trim(), EXCERPT_CHARS) : said.excerpt;
    items.push({ id: `${channel}/${post.id}`, at: new Date(at).toISOString(), title, excerpt, url: `https://t.me/${channel}/${post.id}` });
  }
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : -1)).slice(0, MAX_ITEMS);
}

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
/** «30 листопада з 08:00 до 18:00 …» — a day and its hours are what a repair notice opens with. */
const REPAIR_OPENS = new RegExp(`^(\\d{1,2})\\s+(${MONTHS.join('|')})\\s+з\\s+(\\d{1,2})[:.](\\d{2})\\s+до\\s+(\\d{1,2})[:.](\\d{2})(?!\\d)`, 'iu');
const REPAIR = /ремонт/iu;
const NO_LIGHT = /світло\s+буде\s+відсутн|буде\s+відсутн\S*\s+світло|без\s+світла|без\s+електропостачання|знеструм|відключен/iu;
/** A day this far from today is not a date the banner means. */
const REPAIR_HORIZON_DAYS = 14;

const two = (value) => String(value).padStart(2, '0');

/**
 * The repairs ДТЕК announces in the banner over the schedule on its own site (`attention.text` of the region's file; see
 * lib/dtek-emergency.mjs `readBanner` for the order it is also read for). Three of them for Одещина in ten days of November 2026:
 * «30 листопада з 08:00 до 18:00 для проведення планових ремонтів у частині Ізмаїльського та Одеського районів області, зокрема
 * Пересипського району міста Одеси, буде відсутнє світло. Терміни можуть бути подовжені через тривогу.» and «25 листопада з 08:00
 * до 20:00 енергетики ДТЕК Одеські електромережі виконають невідкладні ремонти обладнання. У цей час для безпеки робіт світло
 * буде відсутнє в частині Пересипського району Одеси.» The channel says nothing of them and no черга's hours show them, so on
 * the day the app tells a whole district the light is on by the schedule.
 *
 * A paragraph is a repair when it opens with a day and hours, names a repair and says the light will be off — nothing looser:
 * «Фіксуються відключення у частині Подільського району» is the same banner an hour later with other districts, and
 * «сьогодні з 07:30 до 24:00 діють стабілізаційні відключення» is the schedule. It is news until its day is over.
 *
 * @returns {Array<{ day: string, from: string, to: string, text: string }>} `day` as 2026-11-30, by the Kyiv calendar
 */
export function repairsOf(text, { now = new Date() } = {}) {
  const today = kyivDayStart(now);
  const found = [];
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    const paragraph = line.replace(/\s+/gu, ' ').trim();
    const opens = paragraph.match(REPAIR_OPENS);
    if (!opens || !REPAIR.test(paragraph) || !NO_LIGHT.test(paragraph)) continue;
    const [, day, monthName, fromHour, fromMinute, toHour, toMinute] = opens;
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (Number(day) < 1 || Number(day) > 31 || Number(fromHour) > 24 || Number(toHour) > 24) continue;
    // The banner gives no year: it is the one that puts the day next to today (a January date read in December is next year's).
    const year = new Date(today * 1000 + 12 * 3600 * 1000).getUTCFullYear();
    const start = [year - 1, year, year + 1]
      // Noon UTC of a calendar day is that same day in Kyiv.
      .map((candidate) => new Date(Date.UTC(candidate, month, Number(day), 12)))
      .filter((date) => date.getUTCMonth() === month)
      .map((date) => kyivDayStart(date))
      .reduce((best, candidate) => (best === null || Math.abs(candidate - today) < Math.abs(best - today) ? candidate : best), null);
    if (start === null || start < today || start - today > REPAIR_HORIZON_DAYS * 86400) continue;
    const date = new Date(start * 1000 + 12 * 3600 * 1000);
    found.push({
      day: `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`,
      from: `${two(fromHour)}${fromMinute}`, to: `${two(toHour)}${toMinute}`, text: paragraph
    });
  }
  return found;
}

/**
 * The banner's repairs as items of the region's feed, in the shape `feedOf` gives a post. The banner has no clock of its own, so
 * an item is dated when this server first saw it and keeps the date it has in the feed being served; its address is the
 * operator's own page, where the banner stands. The id is the day and the hours: a word the operator changes is the same notice
 * reworded, other hours are another notice.
 *
 * @param {{ region: string, site: string, now?: Date, served?: Array<{ id: string, at: string }> | null }} options
 */
export function bannerItems(text, { region, site, now = new Date(), served = null } = {}) {
  const held = new Map((served ?? []).map((item) => [item.id, Date.parse(item.at)]));
  const items = [];
  for (const repair of repairsOf(text, { now })) {
    let id = `dtek-site/${region}/${repair.day}/${repair.from}-${repair.to}`;
    while (items.some((item) => item.id === id)) id += '+';
    const at = held.get(id);
    const said = headlineOf(repair.text);
    items.push({ id, at: new Date(Number.isFinite(at) && at <= now.getTime() ? at : now.getTime()).toISOString(), title: said.title, excerpt: said.excerpt, url: site });
  }
  return items;
}

const SERVED = 'https://koly-svitlo.web.app/v1';

/** A region's feed as the site serves it now: its items, or null when there is none (a 404). Anything else is an error. */
async function servedItems(region) {
  const response = await fetch(`${SERVED}/news-${region}.json`, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const items = (await response.json())?.items;
  return Array.isArray(items) ? items : null;
}

/** The banner in the region's file as this cycle left it in the tree, or '' when there is no file or no banner. */
async function bannerOf(outDir, region) {
  try {
    return String(JSON.parse(await readFile(join(outDir, `${region}.json`), 'utf8'))?.attention?.text ?? '');
  } catch {
    return '';
  }
}

/**
 * Writes `news-<region>.json` for every region with a channel — only the ones whose feed changed, and never over a good file
 * when the channel could not be read.
 *
 * A region whose file carries ДТЕК's banner (`banner` in NEWS_SOURCES; `sites` gives the page it stands on) gets the banner's
 * repairs among its posts. The feed being served is asked only while there is such a repair — it is where the item's date is
 * kept, the tree being cleaned every cycle (vps/run.sh); when it cannot be asked the feed is left as it is for this cycle,
 * like a channel that could not be read, so a notice is neither dropped nor dated anew.
 *
 * @returns {Promise<{ written: number, failed: number, regions: number }>}
 */
export async function publishNews({
  outDir, now = new Date(), read = pageOf, sources = NEWS_SOURCES, known = null, sites = null, readServed = servedItems
} = {}) {
  const pages = new Map();
  const pageFor = (channel) => {
    if (!pages.has(channel)) pages.set(channel, Promise.resolve().then(() => read(channel)));
    return pages.get(channel);
  };
  let written = 0;
  let failed = 0;
  for (const source of sources) {
    if (known && !known.has(source.region)) continue;
    let posts;
    try {
      posts = await pageFor(source.channel);
    } catch (error) {
      failed++;
      console.warn(`[news] ${source.region}: ${source.channel} not read: ${error.message}`);
      continue;
    }
    let items = feedOf(posts, { channel: source.channel, opens: source.opens ?? null, now });
    const site = source.banner ? sites?.get(source.region) : null;
    const banner = site ? await bannerOf(outDir, source.region) : '';
    if (banner && repairsOf(banner, { now }).length) {
      let served;
      try {
        served = await readServed(source.region);
      } catch (error) {
        failed++;
        console.warn(`[news] ${source.region}: served feed not read: ${error.message}`);
        continue;
      }
      const repairs = bannerItems(banner, { region: source.region, site, now, served });
      items = [...repairs, ...items]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : -1))
        .slice(0, MAX_ITEMS);
    }
    const body = JSON.stringify({ items });
    const file = join(outDir, `news-${source.region}.json`);
    const held = await readFile(file, 'utf8').catch(() => null);
    if (held === body) continue;
    await writeFile(file, body, 'utf8');
    written++;
  }
  return { written, failed, regions: sources.length };
}
