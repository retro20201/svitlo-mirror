import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getText, USER_AGENT } from './http.mjs';
import { kyivDayStart } from './canonical.mjs';
import { decodeEntities } from './national-news.mjs';
import { headlineOf, MAX_ITEMS } from './operator-posts.mjs';

/**
 * «Новини оператора» for Волинь, from the line ПрАТ «Волиньобленерго» writes in red over its schedule — `v1/news-volyn.json`,
 * the shape lib/operator-posts.mjs writes for the regions that have a Telegram channel.
 *
 * The day's picture (sources/volyn.mjs) is drawn for the whole oblast, and what narrows it is said in words on the operator's
 * own page, just above the frame the picture stands in: on 28 грудня 2026 it was «28.12.2026 будуть застосовуватись заходи
 * обмеження споживання лише у Камінь-Каширському та Ковельському районах Волинської області (для інших районів області без
 * обмежень)». The «poweron» service the picture is read from has no such text, so a person in Луцький район was shown the
 * hours of a queue that was not being switched off, and heard otherwise from nobody (a reader's letter that evening).
 *
 * The app cannot tell one district from another — a person picks a queue — so the line is passed on as the operator's words:
 * the paragraph as the headline and its excerpt, and the address of the page it stands on.
 *
 * The page answers Ukrainian addresses only; this server is one, and names itself as it does everywhere (lib/http.mjs).
 * robots.txt allows the page. It is hand-written and changes a few times a day at most, so it is asked on a slow turn in the
 * first minutes of each quarter of an hour — about once in fifteen minutes — and the served feed is put back on the turns
 * between: the checkout is cleaned every cycle (vps/run.sh), and a full deploy of a tree without the file would take it off
 * the site.
 *
 * A notice has no clock of its own: `at` is when this server first saw it, kept from the served feed afterwards. It stays in
 * the feed while it stands on the page, and leaves it when the operator takes it down or when the last day it names is over.
 */
export const PAGE = 'https://energy.volyn.ua/spozhyvacham/perervy-u-elektropostachanni/hrafik-vidkliuchen/';
const SERVED = 'https://koly-svitlo.web.app/v1/news-volyn.json';
const REGION = 'volyn';

/** The frame the day's picture stands in: what is above it is said about the schedule. */
const FRAME = /<iframe\b[^>]*\bvoe-poweron\.inneti\.net/iu;
const PARAGRAPH = /<p\b[^>]*>[\s\S]*?<\/p>/giu;
/** Red: the class the page uses, or the colour written out. */
const RED = /\btext-danger\b|color\s*:\s*(?:red|#f00\b|#ff0000|#dc3545)/iu;
/** A line shorter than this is a label, not a notice. */
const MIN_CHARS = 25;
const DAY = /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?![\d.])/gu;

const textOf = (html) => decodeEntities(String(html ?? '').replace(/<[^>]+>/gu, ' ')).replace(/\s+/gu, ' ').trim();

/**
 * The red paragraphs standing over the schedule, in the page's order. A page without the schedule's frame is not this page —
 * a block page, or a new layout — and is an error, not "no notice".
 *
 * @returns {string[]}
 */
export function noticesOf(html) {
  const page = String(html ?? '');
  const frame = page.search(FRAME);
  if (frame < 0) throw new Error('the schedule frame is not on the page');
  const notices = [];
  for (const [paragraph] of page.slice(0, frame).matchAll(PARAGRAPH)) {
    if (!RED.test(paragraph)) continue;
    const text = textOf(paragraph);
    if (text.length >= MIN_CHARS && !notices.includes(text)) notices.push(text);
  }
  return notices;
}

/** The last day a notice names («28.12.2026», «28.12.2026 та 29.12.2026») as the start of that day in Kyiv, in seconds; null when it names none. */
export function lastDayOf(text) {
  let last = null;
  for (const [, day, month, year] of String(text ?? '').matchAll(DAY)) {
    if (Number(day) < 1 || Number(day) > 31 || Number(month) < 1 || Number(month) > 12) continue;
    // Noon UTC of that calendar day is that same day in Kyiv, whichever side of the clock change it is on.
    const start = kyivDayStart(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12)));
    if (last === null || start > last) last = start;
  }
  return last;
}

/** The same words are the same notice, however the page spaces or cases them. */
export const idOf = (text) => `volyn-site/${createHash('sha256').update(text.toLowerCase().replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 12)}`;

/**
 * The notices as the region's feed, newest first.
 *
 * @param {string[]} notices
 * @param {{ now?: Date, served?: Array<{ id: string, at: string }> | null }} options `served`: the feed on the site now.
 */
export function feedOf(notices, { now = new Date(), served = null } = {}) {
  const held = new Map((served ?? []).map((item) => [item.id, Date.parse(item.at)]));
  const today = kyivDayStart(now);
  const items = [];
  for (const text of notices) {
    const last = lastDayOf(text);
    if (last !== null && last < today) continue;
    const id = idOf(text);
    if (items.some((item) => item.id === id)) continue;
    const at = held.get(id);
    items.push({
      id, at: new Date(Number.isFinite(at) && at <= now.getTime() ? at : now.getTime()).toISOString(), ...headlineOf(text), url: PAGE
    });
  }
  // Seen together, they keep the page's order: the sort is stable.
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MAX_ITEMS);
}

/** The first minutes of each quarter of an hour: with a slow turn every six minutes or so, about one reading in fifteen. */
export const isDue = (now = new Date()) => now.getUTCMinutes() % 15 < 6;

/** The feed as the site serves it: its text, or null when there is none yet (a 404). Anything else is an error. */
async function servedCopy() {
  const response = await fetch(SERVED, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

const itemsOf = (text) => {
  try {
    const items = JSON.parse(text)?.items;
    return Array.isArray(items) ? items : null;
  } catch {
    return null;
  }
};

/**
 * Writes `news-volyn.json`: the page read anew when `ask` is set and it answers, the served feed put back otherwise. Nothing
 * is written while there has never been a notice — a region without a feed is a region the app shows no operator news for.
 *
 * @returns {Promise<{ written: boolean, asked: boolean, failed: boolean, changed: boolean }>} `changed`: the feed differs from the served one.
 */
export async function publishVolynNews({
  outDir, now = new Date(), ask = true, read = () => getText(PAGE, { retries: 1, timeoutMs: 20000 }), readServed = servedCopy
} = {}) {
  const servedText = await readServed();
  const served = servedText === null ? null : itemsOf(servedText);
  let body = served ? servedText : null;
  let failed = false;
  if (ask) {
    try {
      const items = feedOf(noticesOf(await read()), { now, served });
      if (items.length || served) {
        const fresh = JSON.stringify({ items });
        // The same items are the same feed, whatever the served copy's spacing.
        if (!served || JSON.stringify({ items: served }) !== fresh) body = fresh;
      }
    } catch (error) {
      failed = true;
      console.warn(`[news] ${REGION}: ${PAGE} not read: ${error.message}`);
    }
  }
  if (body === null) return { written: false, asked: ask, failed, changed: false };
  await writeFile(join(outDir, `news-${REGION}.json`), body, 'utf8');
  return { written: true, asked: ask, failed, changed: body !== servedText };
}
