import { getJSON, getText } from '../lib/http.mjs';
import { validate, kyivDayStart } from '../lib/canonical.mjs';
import { markCarried, carriedParts } from '../lib/carried.mjs';
import { readEmergencyFromChannel, readBanner } from '../lib/dtek-emergency.mjs';
import { combine, fetchYasno } from './yasno.mjs';

/**
 * ДТЕК regions, taken from the open `outage-data-ua` mirror (MIT) rather than scraped directly.
 *
 * ДТЕК's own pages sit behind a WAF that only a real browser gets through, so the upstream project
 * runs Playwright and publishes the extracted `DisconSchedule` verbatim. Consuming that is both
 * politer (one browser session for everyone instead of one per app) and less fragile than
 * maintaining our own headless fleet. If it ever stops, `UPSTREAM` is the only line to change.
 *
 * The payload is already in canonical shape — it *is* the shape the canonical format was modelled
 * on — so this adapter validates and passes it through rather than transforming it.
 */
const UPSTREAM = 'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data';
const HEAD = 'https://api.github.com/repos/uapowerguardkit/outage-data-ua/commits/main';

/**
 * Where to read this cycle's files: the upstream's newest commit, by its hash.
 *
 * `raw.githubusercontent.com/…/main/…` is served from a cache for up to five minutes
 * (`max-age=300`, and a query string does not get past it), on top of the upstream's own
 * five-minute run and this mirror's: on 7 жовтня 2026 a ДТЕК revision stamped 21:13 reached
 * Київська область's phones at 21:35. A path by commit hash is never stale. One API call per cycle
 * for all four regions — well inside the 60 an hour GitHub allows without a token; if it fails, the
 * branch path as before.
 */
let pinned = null;
export async function upstreamBase(get = getText, now = Date.now()) {
  if (pinned && now - pinned.at < 60_000) return pinned.base;
  try {
    const sha = String(await get(HEAD, { headers: { accept: 'application/vnd.github.sha' }, retries: 0, timeoutMs: 8000 })).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit hash: ${sha.slice(0, 40)}`);
    pinned = { at: now, base: `https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/${sha}/data` };
    return pinned.base;
  } catch {
    return UPSTREAM;
  }
}

const REGION_FILES = {
  kyiv: 'kyiv',
  'kyiv-region': 'kyiv-region',
  dnipro: 'dnipro',
  odesa: 'odesa'
};

/**
 * The upstream payload as the app should get it.
 *
 * `region.queuePattern` keeps only the queues the operator actually runs: ДТЕК Київ still names
 * 120 queues and carries six template rows (1.2–6.2) from the old twelve-queue scheme, while every
 * day table it publishes uses its 60 groups «N.1».
 *
 * A template that marks nothing anywhere says nothing, and is dropped. The app draws a template day
 * as «вимкнень не заплановано», so in October 2026, with ДТЕК Київ's template clear for all 60
 * groups all week while its day tables cut them, every Kyiv user saw tomorrow and the whole week
 * green before ДТЕК had published anything. Without the template, tomorrow appears when ДТЕК
 * publishes it. The moment the operator marks anything in the template again, it is kept as before.
 */
export function shape(payload, region) {
  const keep = region.queuePattern ? (key) => region.queuePattern.test(key) : () => true;
  const preset = { ...(payload.preset ?? {}) };
  if (preset.sch_names) {
    preset.sch_names = Object.fromEntries(Object.entries(preset.sch_names).filter(([key]) => keep(key)));
  }
  const rows = Object.entries(preset.data ?? {}).filter(([key]) => keep(key));
  const saysSomething = rows.some(([, week]) =>
    Object.values(week).some((day) => Object.values(day).some((state) => state !== 'yes')));
  preset.data = saysSomething ? Object.fromEntries(rows) : {};

  return {
    ...payload,
    preset,
    regionId: region.id,
    regionAffiliation: payload.regionAffiliation || region.title,
    meta: { ...(payload.meta ?? {}), source: 'dtek' }
  };
}

/**
 * Why a copy is not taken: it is an older look at ДТЕК's site than the one phones already have. `null` when it may be.
 *
 * `lastUpdated` is the moment the upstream's run read the site, so a copy can only be later than the one before it. On
 * 4 грудня 2026 a new repository appeared under the name outage-data-ua had left, with a snapshot of 30 листопада: it was
 * whole, it passed `validate`, and from 15:06 to 17:34 Київщина and Одеса were served a table five days old with nothing
 * for today, and no line of the log said so. Refused, such a copy fails the region: what phones have stays, marked stale,
 * and where YASNO carries the region it is served from there.
 *
 * An hour's step is let through: a read by branch may meet the raw cache, and a copy YASNO alone made is stamped with the
 * hour it was made, not read. A stamp from the future measures nothing and refuses nothing.
 */
const STEP_BACK_MS = 60 * 60 * 1000;
export function wentBack(snapshot, previous, now = Date.now()) {
  const had = Date.parse(previous?.lastUpdated ?? '');
  const got = Date.parse(snapshot?.lastUpdated ?? '');
  if (!Number.isFinite(had) || !Number.isFinite(got) || had > now + 10 * 60 * 1000) return null;
  if (had - got <= STEP_BACK_MS) return null;
  return `outage-data-ua went back: its copy was read ${snapshot.lastUpdated}, the one published ${previous.lastUpdated}`;
}

async function fetchUpstream(region) {
  const file = REGION_FILES[region.id];
  if (!file) throw new Error(`dtek adapter has no file for "${region.id}"`);

  const snapshot = shape(await getJSON(`${await upstreamBase()}/${file}.json`), region);

  const problems = validate(snapshot);
  if (problems.length) throw new Error(problems.join('; '));
  const back = wentBack(snapshot, region.previous);
  if (back) throw new Error(back);
  return snapshot;
}

/**
 * Where YASNO carries the region (`region.yasno`), its copy is read too and the two are combined
 * (sources/yasno.mjs). With outage-data-ua down, YASNO's part is offered to the mirror as
 * `error.fallback`: published only when no relayed copy stands in, and marked stale either way,
 * so GitHub keeps reading the region whole.
 */
export async function fetchRegion(region) {
  return withSiteBanner(await readRegion(region));
}

/**
 * ДТЕК's own banner over the schedule (`attention.text`; lib/dtek-emergency.mjs `readBanner`) adds today to `fact.emergency` while
 * it says an order is in force, and gives the warning its words when nothing else has. It only adds — YASNO's days and the
 * channel's districts stand as they were — and it ends with the banner: the next read without the words is a read without the day.
 * A read that leaned wholly on the served copy is no look at the banner and is left alone.
 */
export function withSiteBanner(snapshot, { now = new Date(), log = (line) => console.log(`[dtek-banner] ${line}`) } = {}) {
  const parts = carriedParts(snapshot);
  const line = parts === true ? null : readBanner(snapshot?.attention?.text);
  if (!line) return snapshot;
  const today = kyivDayStart(now);
  const marked = (snapshot.fact?.emergency ?? []).map(Number);
  if (!marked.includes(today)) log(`${snapshot.regionId}: emergency by the site's banner (${line.slice(0, 90)})`);
  const result = {
    ...snapshot,
    fact: {
      ...snapshot.fact,
      emergency: [...new Set([...marked, today])].sort((a, b) => a - b),
      emergencyNote: snapshot.fact?.emergencyNote ?? `«${line}» — сайт ДТЕК`
    }
  };
  // The banner is a look at the order itself; whatever else was carried stays carried.
  return markCarried(result, (parts ?? []).filter((part) => part !== 'emergency'));
}

async function readRegion(region) {
  if (region.emergencyTelegram && !region.yasno) return withChannelEmergency(await fetchUpstream(region), region);
  if (!region.yasno) return fetchUpstream(region);
  const [upstream, yasno] = await Promise.allSettled([fetchUpstream(region), fetchYasno(region)]);
  const settled = settle(upstream, yasno, region);
  // Київ: YASNO marks an order of Укренерго when it gets to it, ДТЕК's channel when it makes it — an hour and
  // a quarter apart on 29 October 2026 (the post at 08:45, YASNO's feed still empty at 10:02).
  return region.emergencyTelegram ? withChannelEmergency(settled, region) : settled;
}

/**
 * A region YASNO does not carry (Київщина) learns of an order of Укренерго from ДТЕК's channel
 * (lib/dtek-emergency.mjs): `fact.emergency` is today while it is on, and `fact.emergencyNote` the districts
 * the post named, in its words — only for apps that learn to show it. When the channel does not answer, the
 * warning phones already have stays, marked as carried: it is what they have, not a second look.
 */
export async function withChannelEmergency(
  snapshot, region, { read = readEmergencyFromChannel, now = new Date(), log = (line) => console.log(`[dtek-emergency] ${line}`) } = {}
) {
  let reading = null;
  try {
    const hours = region.emergencyTelegram?.maxAgeHours;
    reading = await read({
      area: region.emergencyTelegram?.area ?? 'oblast', now, channel: region.emergencyTelegram?.channel,
      maxAgeMs: hours ? hours * 3600 * 1000 : undefined, skip: region.emergencyTelegram?.skip
    });
  } catch (error) {
    log(`${region.id}: channel failed: ${error.message}`);
  }
  // A region YASNO also carries has its own `emergency` already: the channel only adds to it. A channel that is
  // silent, or says nothing is on, leaves YASNO's word as it was — it never takes one back.
  if (region.yasno) {
    if (!reading?.active) return snapshot;
    log(`${region.id}: emergency since ${reading.since}${reading.note ? ` (${reading.note})` : ''}`);
    const days = [...new Set([...(snapshot.fact?.emergency ?? []).map(Number), kyivDayStart(now)])].sort((a, b) => a - b);
    const note = snapshot.fact?.emergencyNote ?? reading.note;
    return { ...snapshot, fact: { ...snapshot.fact, emergency: days, ...(note ? { emergencyNote: note } : {}) } };
  }
  const { emergency, emergencyNote, ...rest } = snapshot.fact ?? {};
  if (!reading) {
    const today = kyivDayStart(now);
    const held = (region.previous?.fact?.emergency ?? []).map(Number).filter((day) => day >= today);
    if (!held.length) return { ...snapshot, fact: rest };
    const note = region.previous?.fact?.emergencyNote;
    return markCarried({ ...snapshot, fact: { ...rest, emergency: held, ...(note ? { emergencyNote: note } : {}) } }, ['emergency']);
  }
  if (!reading.active) return { ...snapshot, fact: rest };
  log(`${region.id}: emergency since ${reading.since}${reading.note ? ` (${reading.note})` : ''}`);
  return { ...snapshot, fact: { ...rest, emergency: [kyivDayStart(now)], ...(reading.note ? { emergencyNote: reading.note } : {}) } };
}

export function settle(upstream, yasno, region, log = (line) => console.log(`[yasno] ${line}`)) {
  if (yasno.status === 'rejected') log(`${region.id}: yasno failed: ${yasno.reason?.message}`);
  if (yasno.value?.emergency?.length) log(`${region.id}: emergency shutdowns on ${yasno.value.emergency.join(', ')}`);
  const combined = (copy) => combine({ upstream: copy, yasno: yasno.value ?? null, previous: region.previous, region, log });

  if (upstream.status === 'rejected') {
    const error = upstream.reason instanceof Error ? upstream.reason : new Error(String(upstream.reason));
    if (yasno.status === 'fulfilled') {
      const fallback = combined(null);
      if (!validate(fallback).length) error.fallback = fallback;
    }
    throw error;
  }
  const snapshot = combined(upstream.value);
  const problems = validate(snapshot);
  if (problems.length) {
    // YASNO must never fail a region outage-data-ua alone can serve.
    log(`${region.id}: combined copy invalid (${problems.join('; ')}); serving outage-data-ua's`);
    return upstream.value;
  }
  return snapshot;
}
