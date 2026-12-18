/**
 * `note` is rendered to the user in the picker INSTEAD of the per-status explanation, so it must
 * read as a fact about the operator, not as a implementation detail. Anything technical belongs in
 * a comment here. Sources, for the record: Харків/Запоріжжя/Черкаси/Кіровоград come from the operators'
 * own Telegram channels, Тернопіль from api-poweron.toe.com.ua, Івано-Франківськ from be-svitlo.oe.if.ua
 * (the API behind the operator's svitlo.oe.if.ua), Львів from the schedule text at api.loe.lviv.ua,
 * Волинь from the picture its api-voe-poweron.inneti.net publishes, Суми, Закарпаття and
 * Чернігів from the pictures (and Чернігів's text amendments) they post to Telegram.
 * Херсон's schedule page answers 200 with an empty body, and has since December 2023.
 *
 * Registry of every region the app can offer, and where its schedule comes from.
 *
 * `status` is published to the app in `index.json`, so a region can be switched on without an
 * App Store release — and, just as importantly, a region whose source breaks can be switched
 * back off the same way.
 *
 *   live      — an adapter produces a usable schedule right now
 *   seasonal  — the operator publishes a queue×hour table only while restrictions are in force.
 *               Out of season the page is an address-lookup form with nothing to parse, so an
 *               adapter cannot be written *or verified* until schedules return. `probe.mjs`
 *               watches these and reports the moment one starts publishing.
 *   blocked   — the operator deliberately blocks automated access. Verified 2026-08-27 with
 *               Playwright: headless, headed, and a real Chrome driven over CDP all get
 *               Cloudflare's "Sorry, you have been blocked" — a hard block, not a JS challenge
 *               that waiting solves. Getting in would mean defeating an anti-bot measure the
 *               operator put up on purpose, on their bandwidth. Not a scraping problem: the way
 *               in is asking them for access, the same conclusion reached about the aggregator's
 *               disallowed API.
 *   noFeed    — the operator does not publish a machine-readable queue schedule at all
 *               (PDF/XLSX/images only, or address lookup instead of queues)
 *   occupied  — no schedule exists to publish
 */
export const REGIONS = [
  // --- live: ДТЕК's DisconSchedule, the richest source we have (weekly preset + half-hours)
  // Its 60 groups are «N.1»; see sources/dtek.mjs `shape` for why the rest and an empty template go.
  { id: 'kyiv',          title: 'Київ',                subtitle: 'місто',            operator: 'ДТЕК Київські електромережі',            source: 'dtek', site: 'https://www.dtek-kem.com.ua/ua/shutdowns', siteByAddress: true,     status: 'live',
    queuePattern: /^GPV\d+\.1$/, staysLive: true, yasno: { regionId: 25, dsoId: 902 },
    // YASNO's `EmergencyShutdowns` comes late: ДТЕК's channel announces each order of Укренерго first (lib/dtek-emergency.mjs).
    // And it writes the end itself («повертаємось до графіків», «скасовано»): the order of 3 November, 05:18 UTC, was never ended,
    // the banner went at 19:18 on the twelve hours, and a person in the dark at 23:07 wrote that nothing had warned them.
    // An order is believed until the channel ends it, for a day and a half at most.
    emergencyTelegram: { area: 'city', maxAgeHours: 36 } },
  { id: 'kyiv-region',   title: 'Київська область',    subtitle: 'область',          operator: 'ДТЕК Київські регіональні електромережі', source: 'dtek', site: 'https://www.dtek-krem.com.ua/ua/shutdowns', siteByAddress: true,    status: 'live',
    // YASNO has nothing for the oblast: ДТЕК's own channel announces each order of Укренерго (lib/dtek-emergency.mjs).
    emergencyTelegram: { area: 'oblast', maxAgeHours: 36 } },
  { id: 'dnipro',        title: 'Дніпро',              subtitle: 'ДТЕК: місто та область', operator: 'ДТЕК Дніпровські електромережі',          source: 'dtek', site: 'https://www.dtek-dnem.com.ua/ua/shutdowns', siteByAddress: true,    status: 'live',
    // YASNO marks the days; the channel names the districts and comes first (lib/dtek-emergency.mjs, area 'dnipro').
    // ДТЕК's list of queues here also has «ЦЕК 1.1» … «ЦЕК 6.2» (GPV1001.1 … GPV1006.2) — ЦЕК's subscribers, for whom ДТЕК publishes
    // no day table: `cekQueues` fills their hours from ЦЕК's own channel (lib/cek-in-dnipro.mjs).
    // Укренерго's list stands in when both are silent (lib/ukrenergo-emergency.mjs): on 19 November 2026 it named Дніпропетровська
    // область at 10:39, neither of the two said a word all day, and ДТЕК's bot answered «Екстренні відключення» for an address in Дніпро.
    yasno: { regionId: 3, dsoId: 301 }, emergencyTelegram: { area: 'dnipro', maxAgeHours: 36 }, cekQueues: true,
    // Since the table of 07:21 on 26 November 2026 ДТЕК runs eighteen queues here, «1.1» … «18.1», in place of «1.1» … «6.2», and
    // YASNO lists the same eighteen. Its page still names «N.2» for all of them and keeps the template rows of 1.2 … 6.2: someone
    // on 2.2 was told «відключень не заплановано» from such a row that evening, in a queue no table serves. Without the rows the
    // app asks for the queue again (as in Київ, sources/dtek.mjs `shape`). ЦЕК's twelve keep both halves.
    queuePattern: /^GPV(?:\d{1,2}\.1|100\d\.[12])$/,
    emergencyUkrenergo: { oblast: 'Дніпропетровськ' } },
  { id: 'odesa',         title: 'Одеса',               subtitle: 'місто та область', operator: 'ДТЕК Одеські електромережі',              source: 'dtek', site: 'https://www.dtek-oem.com.ua/ua/shutdowns', siteByAddress: true,    status: 'live', emergencyUkrenergo: { oblast: 'Одеськ' } },

  // The Dnipropetrovsk-oblast subscribers of ПрАТ «ПЕЕМ «ЦЕК», whom ДТЕК does not serve — Жовті Води, Вільногірськ, Павлоград, part of
  // Дніпро and Кривий Ріг. Its own hours under the same queue numbers as ДТЕК's, from its channel @cek_info (sources/cek.mjs); the
  // address dictionary is the operator's own page (tools/addr/build-cek.mjs). `seasonal` until a table is published, `live` then.
  { id: 'cek',           title: 'Дніпропетровщина (ЦЕК)', subtitle: 'абоненти ЦЕК',  operator: 'ПрАТ «ПЕЕМ «ЦЕК»',                       source: 'cek', site: 'https://cek.dp.ua/', status: 'seasonal',
    // «Діють ЕКСТРЕНІ ВІДКЛЮЧЕННЯ‼️ ГРАФІКИ ПОГОДИННИХ ВІДКЛЮЧЕНЬ не діють‼️» and «скасування ЕКСТРЕНИХ ВІДКЛЮЧЕНЬ» on its channel.
    // Not the ones addressed to «споживачі м. ПАВЛОГРАД, які відключаються за окремим графіком»: that grid of two queues is not in the
    // app, and its order is not the twelve queues' (13 November 2026: it put the whole region under the warning).
    emergencyTelegram: { area: 'own', channel: 'cek_info', maxAgeHours: 36, skip: /м\.\s*павлоград/iu } },

  // The houses fed from the railway's own networks (sources/uz.mjs): АТ «Укрзалізниця» gives their hours by address, under
  // Укренерго's twelve queues, and they are not the oblenergo's hours. One oblast to begin with (a letter of 28 November 2026
  // asked for these schedules). Its service has no table of the queues, so one address is kept for each, with a second to
  // fall back on where one was found: asked every ten minutes, not every cycle, twelve requests a time. Found on 17 December
  // 2026 by asking 190 addresses over the oblast's ninety towns; every address of a queue had the same hours.
  // The railway moves streets between queues (18 December 2026: Фастів's, between 2.1, 3.2 and 4.2 — the lists below are
  // as its service answered that afternoon). The reader takes an answer for the queue it names, so a move costs a few
  // more requests and a line in the journal, not the region.
  { id: 'uz-kyiv-region', title: 'Київщина (Укрзалізниця)', subtitle: 'споживачі Укрзалізниці', operator: 'АТ «Укрзалізниця»', source: 'uz',
    site: 'https://energy.uz.gov.ua/outages',
    status: 'seasonal', minIntervalMinutes: 10,
    uz: { region: 21, addresses: {
      '1.1': [['Буча', 'пров.Олекси Тихого', '4'], ['м. Ірпінь', 'Авіаконструктора Антонова', '3 А']],
      '1.2': [['с. Ходосівка', 'Дубова Алея', '8'], ['с. Підгірці', 'Вокзальна', '14']],
      '2.1': [['м. Бровари', 'Гельсінської групи', '27']],
      '2.2': [['с. Миронівка', 'Елеваторна', '1']],
      '3.1': [['с. Кожанка', 'Поштова', '1'], ['с. Вільна Тарасівка', 'Спортивна', '14']],
      '3.2': [['м. Фастів', 'вул. 8\u00a0\u00a0Березня', '10'], ['м. Фастів', 'А. Шептицького', '1']],
      '4.1': [['м. Бориспіль', 'Завокзальна', '49'], ['м. Яготин', 'Вокзальна', '11']],
      '4.2': [['м. Боярка', 'Київська', '31А'], ['м. Фастів', 'Галафєєва', '1']],
      '5.1': [['с. Вишневе', 'Балукова', '24'], ['с. Крюківщина', 'Залізнична', '27']],
      '5.2': [['м. Боярка', 'Вокзальна', '2'], ['м. Кагарлик', 'Залізничників', '10']],
      '6.1': [['смт Ворзель', 'Білостоцьких', '21А'], ['м. Буча', 'Володимира Великого', '14']],
      '6.2': [['м. Буча', 'Вокзальна', '71 Б'], ['смт Бородянка', 'Вокзальна', '31']]
    } } },

  // --- seasonal: the API answers, but out of season it returns queue names with no hours,
  //     so the app must not offer it as a working region until schedules come back
  // Only the 12 ГПВ підчерги (`/api/outage-queue/by-type/3`) carry hours, and they are the national
  // 1.1–6.2. ГАВ and СГАВ (types 1 and 2) are live on/off tiles on the operator's page, not
  // schedules, so they are not offered as queues (checked against their /js/app.js on 2026-10-01).
  // Checked 2026-09-13: while no queue schedule is published, people here are still switched off —
  // for the pre-winter repair campaign, street by street. Those lists go out daily and only as
  // photos in the operator's channel, so they are neither mirrored nor parsed. The picker renders
  // `note` as plain text, so the channel is named for search rather than linked.
  { id: 'mykolaiv',      title: 'Миколаївська область', subtitle: 'область',         operator: 'АТ «Миколаївобленерго»',                  source: 'mykolaiv', status: 'seasonal',
    note: 'графік публікують лише під час обмежень; планові ремонтні відключення за адресами — щодня в Telegram-каналі оператора @mk_energy_ua', emergencyUkrenergo: { oblast: 'Миколаївськ' } },

  // --- planned: publishes a queue schedule, adapter still to write
  // Read from the text under their schedule picture (api.loe.lviv.ua, menu items 238 and 256). The
  // probe it replaces watched /shedule-off, a client-side route of their React app: the server
  // answers it with the same 1 195-byte empty shell as the home page, so it could never fire.
  { id: 'lviv',          title: 'Львівська область',   subtitle: 'область',          operator: 'ПрАТ «Львівобленерго»',        source: 'lviv', status: 'seasonal', emergencyUkrenergo: { oblast: 'Львівськ' } },
  // Read from the operator's district Telegram channels, which carry the oblast-wide table verbatim.
  { id: 'kirovohrad',    title: 'Кіровоградська область', subtitle: 'область',       operator: 'АТ «Кіровоградобленерго»',     source: 'kirovohrad', status: 'seasonal', emergencyUkrenergo: { oblast: 'Кіровоградськ' } },
  { id: 'zhytomyr',      title: 'Житомирська область', subtitle: 'область',          operator: 'АТ «Житомиробленерго»',        source: 'zhytomyr', site: 'https://www.ztoe.com.ua/', status: 'seasonal', probe: 'https://www.ztoe.com.ua/',
    // Its channel says «зміни у ГПВ» before its table does (lib/operator-changes.mjs), and «запроваджено аварійні
    // відключення (ГАВ)» when Укренерго orders them (lib/dtek-emergency.mjs, area 'own').
    changesTelegram: { channel: 'ztoe_ua' }, 
    // From about 25 November 2026 ztoe.com.ua answers this reader — any request whose User-Agent names «svitlo-mirror», the
    // app's address or «outage schedule mirror» — with a table its visitors do not see, under a fresh «Дата оновлення». On the
    // 27th queue 1.1 was 10:00–14:00 and 17:00–20:00 on the page and 12:00–16:00 and 20:00–24:00 here; three people wrote that
    // the app was wrong, and the alerts of the 26th had carried the changes of a table nobody had. A browser's User-Agent, or
    // any other, gets the real table — and would be walking around what the operator chose to do. So the page is not asked at
    // all: the region is published without a day table and as unreadable since the 25th, and the app says «Дані оператора
    // недоступні» with the operator's own site (sources/zhytomyr.mjs `withheld`). Lifted only when the operator agrees.
    tableWithheld: { since: '2026-11-24T22:00:00.000Z' },
    // Житомиробленерго writes the end of an order itself («Аварійні відключення на Житомирщині скасовано. Повертаємось до графіків»,
    // 2 November 13:12 UTC, and an edit «UPD: … скасовано» on the post), and on 3 November announced it at 12:50 UTC and never
    // cancelled: a person wrote at 07:03 the next morning that the power had been off since 16:00 — the banner had gone at 02:50,
    // twelve hours after the post. An order is believed until the channel ends it, for a day and a half at most (the channel's
    // page reaches that far back); a channel that does not write ends keeps the twelve.
    emergencyTelegram: { area: 'own', channel: 'ztoe_ua', maxAgeHours: 36 } },
  // Read off the picture the operator posts to @SumyEnergo — its site's own schedule comes from a
  // robots-disallowed /api/. See sources/sumy.mjs and lib/sumy-picture.mjs.
  { id: 'sumy',          title: 'Сумська область',     subtitle: 'область',          operator: 'АТ «Сумиобленерго»',           source: 'sumy', status: 'seasonal',
    // «О 09:07 введені графіки аварійних відключень для 1-5 черг» on its own channel (sources/sumy.mjs; lib/dtek-emergency.mjs, area 'own').
    // It never writes the end of an order (none among the posts of 6–10 November 2026), only the next one, so an order is believed for
    // twelve hours, as Черкаси's is, and not for the day and a half of a channel that ends them.
    emergencyTelegram: { area: 'own', channel: 'SumyEnergo', maxAgeHours: 12 } },
  { id: 'rivne',         title: 'Рівненська область',  subtitle: 'область',          operator: 'АТ «Рівнеобленерго»',          source: 'rivne', site: 'https://www.ez.rv.ua/', status: 'seasonal', probe: 'https://www.ez.rv.ua/grafiky-pogodynnyh-vidklyuchen/', emergencyUkrenergo: { oblast: 'Рівненськ' } },

  // The «403 to every automated request» was Cloudflare refusing non-Ukrainian addresses: from the
  // Kyiv server the operator's address search answers. One house per підчерга (sources/vinnytsia.mjs).
  // `site` is that address search itself — «Чому немає світла?» on the operator's own home page — and not the home page: while
  // the search turns this server away, the app sends the person there for their hours.
  { id: 'vinnytsia',     title: 'Вінницька область',   subtitle: 'область',          operator: 'АТ «Вінницяобленерго»',                   source: 'vinnytsia', site: 'https://disconnection.voe.com.ua/', status: 'seasonal', minIntervalMinutes: 15 },
  // No `emergencyUkrenergo` here while the search turns this server away (HTTP 403 since 16 October 2026): Укренерго's word is added
  // to what an adapter read, a read that fails rewrites nothing, and the index would promise a warning that cannot arrive.
  // energy.volyn.ua answers only Ukrainian IPs, but its schedule is an iframe of the operator's
  // «poweron» service, whose API hands out the day's picture — read by colour, see sources/volyn.mjs.
  { id: 'volyn',         title: 'Волинська область',   subtitle: 'область',          operator: 'ПрАТ «Волиньобленерго»',                  source: 'volyn', site: 'https://energy.volyn.ua/', status: 'seasonal', emergencyUkrenergo: { oblast: 'Волинськ' } },
  // Day-ahead from be-svitlo.oe.if.ua, the open API behind the operator's own svitlo.oe.if.ua —
  // checked 2026-10-01: CloudFront, robots.txt `Allow: /`, no Cloudflare challenge any more.
  // /uk/shutdowns_table on oe.if.ua stays untouched (its robots.txt disallows it). Out of season the
  // API answers `[]`, so the region reports itself seasonal until today or tomorrow is published.
  { id: 'ivano-frankivsk', title: 'Івано-Франківська область', subtitle: 'область',  operator: 'АТ «Прикарпаттяобленерго»',               source: 'ivano-frankivsk', site: 'https://oe.if.ua/', status: 'seasonal', emergencyUkrenergo: { oblast: 'Івано-Франківськ' } },
  { id: 'ternopil',      title: 'Тернопільська область', subtitle: 'область',        operator: 'АТ «Тернопільобленерго»',                 source: 'ternopil', status: 'seasonal', emergencyUkrenergo: { oblast: 'Тернопільськ' } },
  { id: 'kharkiv',       title: 'Харківська область',  subtitle: 'область',          operator: 'АТ «Харківобленерго»',                    source: 'kharkiv', status: 'seasonal',
    // «Години відсутності електропостачання … з урахуванням часу на перемикання (орієнтовно)» (@kharkivenergy, 30–31 October 2026).
    includesSwitching: true,
    // «У Харківській області введено графіки аварійних відключень» on its own channel (lib/dtek-emergency.mjs, area 'own').
    emergencyTelegram: { area: 'own' } },
  // «Blocked» was Cloudflare refusing non-Ukrainian addresses. The operator's own «Група 1–12»,
  // not national підчерги (sources/chernivtsi.mjs).
  { id: 'chernivtsi',    title: 'Чернівецька область', subtitle: 'область',          operator: 'АТ «Чернівціобленерго»',                  source: 'chernivtsi', site: 'https://oblenergo.cv.ua/', status: 'seasonal', emergencyUkrenergo: { oblast: 'Чернівецьк' } },
  // The tables and free-text amendments the operator posts to @chernigivoblenergo; its website
  // bans an address for fetching robots.txt and is not touched.
  { id: 'chernihiv',     title: 'Чернігівська область', subtitle: 'область',         operator: 'АТ «Чернігівобленерго»',                  source: 'chernihiv', status: 'seasonal',
    // «У Чернігівській області застосовано 5 черг Графіка аварійних відключень (ГАВ)» on its own channel (sources/chernihiv.mjs).
    emergencyTelegram: { area: 'own', channel: 'chernigivoblenergo', maxAgeHours: 36 } },
  // The grid the operator posts to @zakarpatenergyofficial, read by colour; the caption dates it.
  { id: 'zakarpattia',   title: 'Закарпатська область', subtitle: 'область',         operator: 'АТ «Закарпаттяобленерго»',                source: 'zakarpattia', status: 'seasonal', emergencyUkrenergo: { oblast: 'Закарпатськ' } },

  // The tables the operator posts as text to @khmelnytskoblenergo since 6 листопада 2026; before that, and whenever the channel holds none, its
  // archive's pictures (sources/khmelnytskyi.mjs). There is no `note`: «лише зображенням» is no longer true while the text is posted.
  { id: 'khmelnytskyi',  title: 'Хмельницька область', subtitle: 'область',          operator: 'АТ «Хмельницькобленерго»',                source: 'khmelnytskyi', site: 'https://hoe.com.ua/', status: 'seasonal', emergencyUkrenergo: { oblast: 'Хмельницьк' } },

  // --- noFeed: nothing machine-readable to parse
  { id: 'cherkasy',      title: 'Черкаська область',   subtitle: 'область',          operator: 'АТ «Черкасиобленерго»',                   source: 'cherkasy', status: 'seasonal',
    // The operator's own channel announces «графіки аварійних відключень (ГАВ)» (lib/dtek-emergency.mjs, area 'own').
    emergencyTelegram: { area: 'own' } },
  { id: 'zaporizhzhia',  title: 'Запорізька область',  subtitle: 'область',          operator: 'АТ «Запоріжжяобленерго»',                 source: 'zaporizhzhia', site: 'https://www.zoe.com.ua/', status: 'seasonal',
    // «Години відсутності електропостачання … (з урахуванням 30 хвилин на перемикання)» on every table (@Zaporizhzhyaoblenergo_news).
    // No `emergencyTelegram`: the operator's site says when the emergency schedules (ГАВ, СГАВ) start and when they are lifted, the
    // channel only when they start — so «Аварійні відключення» is read off the page the tables come from (sources/zaporizhzhia.mjs).
    emergencySite: true,
    includesSwitching: true },
  // The table the old note denied exists: poe.pl.ua's own widget fetches it (sources/poltava.mjs).
  // The site refuses non-Ukrainian addresses, so it only ever arrives from the Kyiv server.
  { id: 'poltava',       title: 'Полтавська область',  subtitle: 'область',          operator: 'АТ «Полтаваобленерго»',                   source: 'poltava', site: 'https://www.poe.pl.ua/', status: 'seasonal', emergencyUkrenergo: { oblast: 'Полтавськ' } },
  // Checked 2026-10-01 from a Kyiv IP: the operator's whole «Відключення» section has answered 200
  // with an empty body since December 2023, winter 2025–26 included, and neither its channel nor
  // the ОВА's has ever carried an hourly table by черга. Outages there follow the shelling.
  // `seasonal` promised a season that does not come.
  { id: 'kherson',      title: 'Херсонська область',  subtitle: 'область',          operator: 'АТ «Херсонобленерго»',                    source: null, status: 'noFeed', note: 'оператор не публікує графіків відключень за чергами' },

  // Not `occupied`: the free part — Краматорськ, Слов'янськ, Дружківка — is ДТЕК's, and ДТЕК
  // publishes its schedule the same way as for Київ. Only on dtek-dem.com.ua, though, behind the
  // same bot wall as every ДТЕК site (checked 2026-10-06 from Kyiv: a 212-byte challenge page), and
  // the open outage-data-ua mirror the other ДТЕК regions come from does not carry Донецьк.
  // «Графіки не публікуються» told people there something untrue.
  { id: 'donetsk',       title: 'Донецька область',    subtitle: 'область',          operator: 'ДТЕК Донецькі електромережі',             source: null, status: 'blocked', note: 'ДТЕК публікує графік лише на своєму сайті та в чат-боті — автоматично його не отримати' },

  // --- occupied
  { id: 'luhansk',       title: 'Луганська область',   subtitle: 'область',          operator: '—',                                       source: null, status: 'occupied' },
  { id: 'crimea',        title: 'АР Крим',             subtitle: 'автономна республіка', operator: '—',                                   source: null, status: 'occupied' }
];


export function regionById(id) {
  return REGIONS.find((region) => region.id === id) ?? null;
}

/**
 * Whether the operator's own data says when it cuts beyond the schedule: YASNO's
 * `EmergencyShutdowns`, so Київ and Дніпро only. Nowhere else is there anything machine-readable
 * to base «Аварійні відключення» on, and the app offers that switch only where this is true.
 * Since then: an operator's channel that announces each order (`emergencyTelegram`), and a site
 * that posts each one and its end (`emergencySite`, Запоріжжя).
 * And for every oblast with none of those, Укренерго's own word (`emergencyUkrenergo`): its channel names the oblasts under an
 * order — «у Сумській, Полтавській, Харківській та Дніпропетровській областях наразі вимушено застосовуються аварійні
 * відключення» — while Полтаваобленерго's page said nothing (a letter of 19 November 2026). `oblast` is the stem the channel
 * declines. A coarse word, for the whole oblast and with no end written: lib/ukrenergo-emergency.mjs says how it is read.
 */
export function hasEmergencySignal(region) {
  // Укрзалізниця writes an order on the same page as its hours (sources/uz.mjs).
  return Boolean(region?.yasno || region?.emergencyTelegram || region?.emergencySite || region?.emergencyUkrenergo || region?.uz);
}

/** A region's row in `index.json`, before a read adds what it found. */
export function indexEntry(region) {
  const entry = {
    id: region.id,
    title: region.title,
    subtitle: region.subtitle,
    operator: region.operator,
    status: region.status
  };
  if (region.note) entry.note = region.note;
  // Shipped builds decode named keys only, so the field is invisible to them.
  if (hasEmergencySignal(region)) entry.emergencySignal = true;
  // Where the person can ask the operator about an outage that is not in the schedule. Only the
  // operators whose own site we already read; a build that does not know the key skips it.
  if (region.site) entry.operatorSite = region.site;
  // That page answers for one address: off now or not, why, and until when (ДТЕК's «Графік відключень» — the same words its
  // bot sends). The app then names the button for it, «Перевірити адресу в оператора»: a person in Дніпро whose queue had
  // light and whose house had none asked for exactly that (19 November 2026). A build that does not know the key skips it.
  if (region.site && region.siteByAddress) entry.operatorSiteByAddress = true;
  // The operator's hours already hold time for switching, so power can be back before they end (a person in Запоріжжя,
  // 3 November 2026: «дали на пів години раніше»). The app says so under the schedule; a build that does not know the key skips it.
  if (region.includesSwitching) entry.includesSwitching = true;
  return entry;
}
