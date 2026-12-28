#!/usr/bin/env node
/**
 * Publishes every region's schedule into `firebase/public/v1/`, which is what the app fetches.
 *
 * Why a mirror at all, when the operators' pages are public:
 *  - **Cache headers.** jsDelivr serves upstream with `max-age=604800`; a phone would happily hold
 *    a week-old outage schedule. Firebase Hosting lets us pin 300 s.
 *  - **One format.** Every operator publishes something different — ДТЕК's `DisconSchedule`,
 *    Миколаїв's half-hour REST API, others' HTML tables. Adapters normalise all of it into the one
 *    shape the app decodes, so Swift never grows a per-region branch.
 *  - **A validation gate.** Publishing a structurally broken file is worse than publishing a stale
 *    one, so anything failing `validate()` leaves the previous copy untouched.
 *
 * `index.json` carries the region list and each region's coverage status, so switching a region on
 * (or off, when its source breaks) needs no App Store release.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { affectsSchedule } from './lib/notify.mjs';
import { unchanged } from './lib/change.mjs';
import { readRelay, staleSince } from './lib/relay.mjs';
import { ADAPTERS } from './adapters.mjs';
import { readsThisCycle } from './lib/lanes.mjs';
import { carriedParts } from './lib/carried.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGIONS, indexEntry } from './regions.mjs';
import { writeCalendars } from './lib/ics.mjs';
import { publishCrowd } from './lib/crowd-fetch.mjs';
import { publishNews } from './lib/operator-posts.mjs';
import { publishNational } from './lib/national-news.mjs';
import { publishVinnytsiaNews } from './lib/voe-news.mjs';
import { publishVolynNews, isDue as volynNoticeDue } from './lib/volyn-notice.mjs';
import { publishWeather } from './lib/weather.mjs';
import { publishArchive } from './lib/archive.mjs';
import { validate, hasSchedule, statusFor, kyivDayStart } from './lib/canonical.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', '..', 'firebase', 'public', 'v1');


async function readExisting(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * One region may take this long; the whole fetch, this long. Adapters run one after another, so
 * without a bound a few operators answering slowly during a wide blackout — the moment the app is
 * for — added up past the Kyiv server's 12-minute limit, and the kill threw away every region's
 * update, Київ's included. A region that runs out of time fails the usual way: its last good copy
 * stays, marked stale. Regions not started once the budget is spent fail the same way.
 */
const REGION_DEADLINE_MS = 120_000;
const CYCLE_BUDGET_MS = 7 * 60_000;

class Deadline extends Error {}

function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Deadline(`${label}: no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const only = process.argv[2];
  const targets = REGIONS.filter(
    (region) => region.source && (!only || region.id === only)
  );

  const startedAt = Date.now();
  // Read up front: a failing region carries forward the time it first failed.
  const indexFile = join(OUT_DIR, 'index.json');
  const previousIndex = await readExisting(indexFile);
  const previousRows = new Map((previousIndex?.regions ?? []).map((row) => [row.id, row]));
  let overran = false;
  let changed = 0;
  let failed = 0;
  /** Regions whose published schedule moved — pushed after the deploy, never before. */
  const notify = [];
  /**
   * Regions read whole by this server this cycle, changed or not: what send-news.mjs may count as
   * a fresh look at the operator. A relayed or partial read is not one, nor one an adapter built on
   * the served copy (lib/carried.mjs). The parts of a fresh region the adapter carried over from
   * that copy are listed apart — `kyiv:emergency`, `chernivtsi:1791493200` — and count as no look.
   */
  const fresh = [];
  const carried = [];
  const entries = new Map();

  // Regions that failed last cycle go last: a source refusing this server costs its full deadline
  // every cycle, and must not use up the budget of the regions that still answer.
  const order = [...REGIONS].sort((a, b) =>
    Number(Boolean(previousRows.get(a.id)?.stale)) - Number(Boolean(previousRows.get(b.id)?.stale)));
  for (const region of order) {
    const entry = indexEntry(region);

    if (!targets.includes(region)) {
      entries.set(region.id, entry);
      continue;
    }

    // Not read this cycle (lib/lanes.mjs): its row and its file stay exactly as they are.
    const previousRow = previousRows.get(region.id);
    if (!readsThisCycle(region, previousRow, {
      slowLane: process.env.MIRROR_SLOW_LANE === '1', slowTurn: process.env.MIRROR_SLOW_TURN === '1'
    })) {
      entries.set(region.id, previousRow);
      continue;
    }
    // When this region was last asked, for `minIntervalMinutes` (lib/lanes.mjs).
    entry.readAt = new Date().toISOString();

    const file = join(OUT_DIR, `${region.id}.json`);
    // What phones have now, for an adapter that must not drop a day just because one of its
    // requests failed this time (Чернівці's tomorrow, Запоріжжя's site).
    const served = await readExisting(file);
    let notStarted = false;
    try {
      let snapshot;
      let relayed = null;
      let partial = false;
      /** Since when the adapter itself says the region has not been read, where it knows (Житомир's withheld table). */
      let heldSince = null;
      try {
        if (Date.now() - startedAt > CYCLE_BUDGET_MS) {
          notStarted = true;
          throw new Deadline('cycle budget spent; not started');
        }
        const { fetchRegion } = await (ADAPTERS[region.source]());
        snapshot = await withDeadline(fetchRegion({ ...region, previous: served }), REGION_DEADLINE_MS, region.id);
        const problems = validate(snapshot);
        if (problems.length) throw new Error(problems.join('; '));
      } catch (error) {
        // The Kyiv server's own read failed; a copy GitHub read for it during this same failure
        // stands in (lib/relay.mjs). Without one, the region fails as before and keeps its copy.
        relayed = process.env.RELAY_DIR
          ? await readRelay(process.env.RELAY_DIR, region.id, { previousRow: previousRows.get(region.id), served })
          : null;
        if (relayed) {
          if (error instanceof Deadline) overran = true;
          console.warn(`[relay] ${region.id}: ${error.message}; publishing GitHub's copy of ${relayed.relayedAt}`);
          snapshot = relayed.snapshot;
        } else if (error.fallback) {
          // Part of the region read another way (Київ and Дніпро from YASNO): better than the old
          // copy, but still stale — kept on GitHub's list until the region reads whole again.
          console.warn(`[partial] ${region.id}: ${error.message}; publishing what the adapter could read`);
          snapshot = error.fallback;
          partial = true;
          heldSince = Number.isFinite(Date.parse(error.since ?? '')) ? error.since : null;
        } else {
          throw error;
        }
      }

      const previous = await readExisting(file);
      const queues = Object.keys(snapshot.preset?.sch_names ?? {}).length;
      entry.queues = queues;
      entry.hasWeeklyPreset = Object.keys(snapshot.preset?.data ?? {}).length > 0;
      entry.hasSchedule = hasSchedule(snapshot);

      entry.status = statusFor(region, snapshot, entry.hasSchedule);
      if (relayed || partial) {
        // Still failing here: kept on the list GitHub reads, so it keeps relaying.
        entry.stale = true;
        entry.staleSince = heldSince ?? staleSince(previousRows.get(region.id));
      }
      const parts = carriedParts(snapshot);
      if (!relayed && !partial && parts !== true) {
        fresh.push(region.id);
        if (parts) carried.push(`${region.id}:${parts.join('+')}`);
      }

      if (unchanged(previous, snapshot)) {
        console.log(`[same]  ${region.id}`);
        entries.set(region.id, entry);
        continue;
      }

      // Decided before the write, while `previous` still holds what phones currently have.
      const worthWaking = affectsSchedule(previous, snapshot);

      snapshot.mirroredAt = new Date().toISOString();
      await writeFile(file, JSON.stringify(snapshot), 'utf8');

      // Only recorded here. The push must not go out until the new file is actually being
      // served — a phone woken before the deploy refetches the old schedule and goes back to
      // sleep believing it is current.
      if (worthWaking) notify.push(region.id);
      const days = Array.isArray(snapshot.fact?.data) ? 0 : Object.keys(snapshot.fact.data).length;
      console.log(
        `[write] ${region.id}: ${queues} queues, ` +
        `${entry.hasWeeklyPreset ? 'weekly preset' : 'no preset'}, ${days} published day(s)`
      );
      changed++;
      entries.set(region.id, entry);
    } catch (error) {
      // A failing adapter keeps the last good copy on disk and reports the region as degraded,
      // rather than removing a schedule people may be relying on right now.
      console.error(`[fail]  ${region.id}: ${error.message}`);
      if (error instanceof Deadline) overran = true;
      failed++;
      const previous = await readExisting(file);
      if (previous) {
        entry.queues = Object.keys(previous.preset?.sch_names ?? {}).length;
        entry.hasWeeklyPreset = Object.keys(previous.preset?.data ?? {}).length > 0;
        entry.stale = true;
        entry.staleSince = staleSince(previousRows.get(region.id));
        // Skipped for time is not refused: GitHub relays only regions this server could not read.
        if (notStarted) entry.notStarted = true;
        // Phones are still served that last good copy. While it covers today or a later day, the
        // region keeps the status the copy earned: otherwise a region that went live from published
        // days (Миколаїв in season) drops back to its declared 'seasonal' for one failed run, and the
        // app takes it out of the picker. A copy whose days have all passed earns nothing.
        const today = kyivDayStart();
        const days = Array.isArray(previous.fact?.data) ? [] : Object.keys(previous.fact?.data ?? {}).map(Number);
        if (days.some((day) => day >= today)) entry.status = statusFor(region, previous);
      } else {
        entry.status = 'planned';
      }
      entries.set(region.id, entry);
    }
  }

  const index = REGIONS.map((region) => entries.get(region.id));

  // A single-region run only learns about that region. Rebuilding the whole index from it would
  // strip `queues`/`hasWeeklyPreset` from every other row, so carry the previous values forward.
  let merged = index;
  if (only && previousIndex?.regions) {
    const before = new Map(previousIndex.regions.map((row) => [row.id, row]));
    merged = index.map((row) => (row.id === only ? row : before.get(row.id) ?? row));
  }

  // The same files as calendars people subscribe to (lib/ics.mjs), from what is on disk now — all of them
  // every cycle, because a full deploy starts from this tree. Never allowed to stop the schedules going out.
  try {
    const written = await writeCalendars(OUT_DIR, REGIONS.filter((region) => region.source));
    if (written) console.log(`[ics]   ${written} calendar file(s) written`);
  } catch (error) {
    console.warn(`[ics]   skipped: ${error.message}`);
  }

  // «За інформацією споживачів»: the marks people chose to share, counted into `v1/crowd.json` (lib/crowd-fetch.mjs). Off until
  // the server says so (SVITLO_CROWD_REPORTS=1 in the unit), and never allowed to stop the schedules going out.
  if (!only && process.env.SVITLO_CROWD_REPORTS === '1') {
    try {
      const crowd = await publishCrowd({
        outDir: OUT_DIR, credentialsPath: process.env.GOOGLE_APPLICATION_CREDENTIALS, known: new Set(REGIONS.map((region) => region.id))
      });
      if (crowd.asked) console.log(`[crowd] ${crowd.reports} report(s)${crowd.written ? ', crowd.json changed' : ''}${crowd.swept ? `, ${crowd.swept} swept` : ''}`);
      if (crowd.written) changed++;
    } catch (error) {
      console.warn(`[crowd] skipped: ${error.message}`);
    }
  }

  // «Новини оператора»: what the operators write about the light on their public channels, as headline + excerpt + link, into
  // `v1/news-<region>.json` (lib/operator-posts.mjs). Off until the server says so (SVITLO_OPERATOR_NEWS=1 in the unit), and
  // never allowed to stop the schedules going out.
  if (!only && process.env.SVITLO_OPERATOR_NEWS === '1') {
    try {
      const news = await publishNews({
        outDir: OUT_DIR, known: new Set(REGIONS.map((region) => region.id)),
        // ДТЕК's banner stands on the region's own page: that is where a repair it announces is read in full.
        sites: new Map(REGIONS.filter((region) => region.site).map((region) => [region.id, region.site]))
      });
      if (news.written || news.failed) console.log(`[news] ${news.written} feed(s) changed${news.failed ? `, ${news.failed} channel(s) not read` : ''}`);
      if (news.written) changed++;
    } catch (error) {
      console.warn(`[news] skipped: ${error.message}`);
    }
  }

  // Вінниччина has no channel: its «Новини оператора» are the news list of the operator's own site (lib/voe-news.mjs) — the one
  // place that says the schedules are in force while the hours themselves cannot be read. Under the same switch; the site is
  // asked on the slow turn only, and the served feed is put back on the turns between.
  if (!only && process.env.SVITLO_OPERATOR_NEWS === '1') {
    try {
      const ask = process.env.MIRROR_SLOW_LANE !== '1' || process.env.MIRROR_SLOW_TURN === '1';
      const voe = await publishVinnytsiaNews({ outDir: OUT_DIR, ask });
      if (voe.changed) {
        console.log('[news] vinnytsia: feed changed');
        changed++;
      }
    } catch (error) {
      console.warn(`[news] vinnytsia skipped: ${error.message}`);
    }
  }

  // Волинь's picture is drawn for the whole oblast; what narrows it — «лише у Камінь-Каширському та Ковельському районах» — the
  // operator writes in red over the schedule on its own page, and that line is its «Новини оператора» (lib/volyn-notice.mjs).
  // Under the same switch; the page is asked on a slow turn about once in fifteen minutes, and the served feed is put back on
  // the turns between.
  if (!only && process.env.SVITLO_OPERATOR_NEWS === '1') {
    try {
      const ask = process.env.MIRROR_SLOW_LANE !== '1' || (process.env.MIRROR_SLOW_TURN === '1' && volynNoticeDue());
      const notice = await publishVolynNews({ outDir: OUT_DIR, ask });
      if (notice.changed) {
        console.log('[news] volyn: feed changed');
        changed++;
      }
    } catch (error) {
      console.warn(`[news] volyn skipped: ${error.message}`);
    }
  }

  // «Новини України»: the headlines of a few outlets into `v1/news-ua.json` (lib/national-news.mjs). Off until the server says so
  // (SVITLO_NATIONAL_NEWS=1), read on the slow turn only — the outlets are not asked every two minutes — and never allowed to stop
  // the schedules going out.
  if (!only && process.env.SVITLO_NATIONAL_NEWS === '1' && (process.env.MIRROR_SLOW_LANE !== '1' || process.env.MIRROR_SLOW_TURN === '1')) {
    try {
      const national = await publishNational({ outDir: OUT_DIR });
      if (national.written || national.failed) console.log(`[news-ua] ${national.written ? 'file changed' : 'unchanged'}, ${national.read} outlet(s) read${national.failed ? `, ${national.failed} not read` : ''}`);
      if (national.written) changed++;
    } catch (error) {
      console.warn(`[news-ua] skipped: ${error.message}`);
    }
  }

  // «Погода»: the temperature and the sky over each region's main city into `v1/weather.json` (lib/weather.mjs). Off until the server
  // says so (SVITLO_WEATHER=1). Every cycle, because every cycle's tree must hold the file for the deploy; the source itself is asked
  // at most every half hour (its own rule), so most cycles only put the served copy back. Never allowed to stop the schedules going out.
  if (!only && process.env.SVITLO_WEATHER === '1') {
    try {
      const weather = await publishWeather({ outDir: OUT_DIR });
      if (weather.asked) console.log(`[weather] ${weather.read} region(s) read${weather.failed ? `, ${weather.failed} not read` : ''}${weather.written ? ', file changed' : ''}`);
      if (weather.written) changed++;
    } catch (error) {
      console.warn(`[weather] skipped: ${error.message}`);
    }
  }

  const payload = { generatedAt: new Date().toISOString(), regions: merged };
  const sameIndex = previousIndex &&
    JSON.stringify(previousIndex.regions) === JSON.stringify(merged);
  if (!sameIndex) {
    await writeFile(indexFile, JSON.stringify(payload), 'utf8');
    changed++;
  }

  // «Архів» (lib/archive.mjs): the day that is over, put away per region for the phones that were not open on it. Only where
  // the server keeps a place for it outside the tree (SVITLO_ARCHIVE_DIR — vps/run.sh), after every region file of the cycle
  // is written, and never allowed to stop the schedules going out.
  if (!only && process.env.SVITLO_ARCHIVE_DIR) {
    try {
      const archive = await publishArchive({
        outDir: OUT_DIR, stateDir: process.env.SVITLO_ARCHIVE_DIR, regions: REGIONS.filter((region) => region.source).map((region) => region.id)
      });
      if (archive.closed) {
        console.log(`[archive] ${archive.closed} day(s) put away`);
        changed++;
      }
    } catch (error) {
      console.warn(`[archive] skipped: ${error.message}`);
    }
  }

  const live = index.filter((r) => r.status === 'live').length;
  console.log(`\nregions: ${live} live of ${index.length} · changed=${changed} failed=${failed}`);

  if (failed === targets.length && targets.length > 0) process.exit(1);
  if (process.env.GITHUB_OUTPUT) {
    await writeFile(
      process.env.GITHUB_OUTPUT,
      `changed=${changed > 0}\nnotify=${notify.join(',')}\nfresh=${fresh.join(',')}\ncarried=${carried.join(',')}\n`,
      { flag: 'a' }
    );
  }
  // An adapter that lost the race is still waiting on its sockets and timers; they would hold the
  // process open long after the cycle's work is written.
  if (overran) process.exit(0);
}

main();
