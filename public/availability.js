// Reads public availability from Periode (the booking system behind
// oslobadstuforening.no) and applies the same rules as its booking page.
// Plain script, so index.html also works when opened straight from disk.
(() => {
  const ORG = '1cKim9HkbQPgrbXOr8ad';
  const ROOT = 'projects/periode-prod/databases/(default)/documents';
  const API = 'https://firestore.googleapis.com/v1/' + ROOT;
  const HOUR = 36e5, DAY = 24 * HOUR;

  // The booking pages linked from /fellesbadstue/. Saunas are discovered from these.
  const GROUPS = [
    'jzr4QyF2FarjQs1jzQZl', // Alle fellesbadstuer
    'ubQxeP6Ym29XPUru1BtP', // Ritualer
    '6GRz0TWweSiLSeDwnNMq', // Sukkerbiten
    'qgZldTz0YiXH8t3fhjit', // Langkaia
    '4o6CNzOg9vnvyPJTk8Jc', // Kroloftet
    'vyROHjrXckSvInqF41pq', // Hvervenbukta
    'XVkTCyedvgsErXIWpNhk', // Nakenbadstue
  ];
  const FIELDS = ['name', 'enabled', 'archived', 'closedDates', 'startDate', 'endDate',
    'generateDaysAhead', 'independentHours', 'parentProduct', 'minTimeBeforeOrder',
    'minTimeBeforeOrderNonEmpty', 'schedule', 'unavailableSchedule', 'discounts', 'price', 'maxOrderSize'];

  // --- Firestore REST ---
  const value = x => {
    const [type, v] = Object.entries(x)[0];
    if (type === 'mapValue') return fields(v.fields);
    if (type === 'arrayValue') return (v.values || []).map(value);
    if (type === 'integerValue') return Number(v);
    return v;
  };
  const fields = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, value(v)]));

  async function post(path, body) {
    const r = await fetch(API + path, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error('Periode svarte ' + r.status);
    return r.json();
  }
  async function getMany(collection, ids, fieldPaths) {
    const rows = await post(':batchGet', {
      documents: ids.map(id => `${ROOT}/${collection}/${id}`), mask: { fieldPaths },
    });
    const byId = new Map(rows.filter(r => r.found)
      .map(r => [r.found.name.split('/').pop(), fields(r.found.fields)]));
    return ids.filter(id => byId.has(id)).map(id => ({ id, ...byId.get(id) }));
  }
  async function getDays(id, from, to) {
    const cond = (op, v) => ({ fieldFilter: { field: { fieldPath: 'date' }, op, value: { stringValue: v } } });
    const rows = await post(`/dateSlots/${ORG}/manifests/${id}:runQuery`, { structuredQuery: {
      select: { fields: [{ fieldPath: 'date' }, { fieldPath: 'slots' }] },
      from: [{ collectionId: 'slots' }],
      where: { compositeFilter: { op: 'AND', filters: [cond('GREATER_THAN_OR_EQUAL', from), cond('LESS_THAN_OR_EQUAL', to)] } },
    } });
    return rows.filter(r => r.document).map(r => fields(r.document.fields));
  }

  // --- Time. Everything is Oslo wall-clock time, stored as if it were UTC. ---
  function osloNow(d = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Oslo', hourCycle: 'h23', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(d).map(x => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  }
  const midnight = iso => Date.parse(iso + 'T00:00:00Z');
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const addDays = (date, n) => iso(midnight(date) + n * DAY);
  const clock = t => {
    const m = Math.round(t * 60);
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  };

  // --- Booking rules ---
  const rawFree = s => s.available - s.reserved + s.cancelled + s.deleted;
  const overlaps = (a, b) => a.time < b.time + b.length && b.time < a.time + a.length;

  function isOpen(m, date, now) {
    if (m.closedDates?.includes(date)) return false;
    if (m.startDate && date < m.startDate.slice(0, 10)) return false;
    if (m.endDate && date > m.endDate.slice(0, 10)) return false;
    return Math.floor((midnight(date) - now) / DAY) <= (m.generateDaysAhead ?? 60);
  }

  function isBookableNow(m, date, slot, now) {
    const weekday = (new Date(midnight(date)).getUTCDay() + 6) % 7; // Monday = 0
    const covers = offset => s => {
      const start = s.hour + (s.minute - offset) / 60;
      return slot.time >= start && slot.time <= start + s.length;
    };
    const rule = m.schedule?.[weekday]?.startTimes?.find(covers(1));
    let lead = rule?.customMinTimeBeforeOrder ?? m.minTimeBeforeOrder ?? 0;
    if (slot.booked - slot.cancelled > 0) lead = m.minTimeBeforeOrderNonEmpty ?? lead;
    const minutesLeft = Math.trunc((midnight(date) + slot.time * HOUR - now) / 6e4);
    if (minutesLeft < lead * 60) return false;
    return !(m.unavailableSchedule?.length === 7
      && m.unavailableSchedule[weekday].startTimes?.some(covers(0)));
  }

  function slotsFor(m, day, now) {
    if (!isOpen(m, day.date, now)) return [];
    const all = day.slots || [];
    return all.filter(s => s.available > 0 && isBookableNow(m, day.date, s, now)).map(s => {
      // Saunas without independent hours share seats between overlapping sessions.
      let free = m.independentHours ? rawFree(s)
        : Math.min(...all.filter(o => o === s || overlaps(o, s)).map(rawFree));
      const delta = m.parentProduct?.slotDelta;
      if (delta > 0) free = Math.floor(free / delta);
      return {
        date: day.date, time: s.time, length: s.length, free: Math.max(0, free), capacity: s.available,
        message: s.customMessage || '', onlyMembers: !!s.onlyMembers,
      };
    }).sort((a, b) => a.time - b.time);
  }

  // --- Links ---
  // Ticket ids differ between saunas (1 is "Voksen" in one and "Medlem" in another), so match on name.
  const TICKETS = { regular: /^\s*(voksen|ikke.medlem)/i, member: /^\s*medlem/i, monthly: /^\s*månedskort/i };
  const ticketId = (m, type) => (m.discounts || [])
    .find(d => !d.adminPriceOnly && !d.hiddenWithoutMembership && TICKETS[type].test(d.name))?.id;

  const bookingUrl = (m, date) => `https://minside.periode.no/booking/${ORG}/${m.id}/${date}`;

  // Link to the last step before payment: `type` for yourself, regular tickets for the rest.
  // Returns null when the sauna doesn't sell that combination.
  function checkoutUrl(m, slot, type, people) {
    const mine = ticketId(m, type), others = ticketId(m, 'regular');
    if (people > m.maxOrderSize || mine == null || (people > 1 && others == null)) return null;
    const quantities = type === 'regular' ? [{ id: mine, amount: people }]
      : [{ id: mine, amount: 1 }, ...(people > 1 ? [{ id: others, amount: people - 1 }] : [])];
    return `https://minside.periode.no/booking-checkout/${ORG}/${m.id}/${slot.date}/${clock(slot.time)}`
      + `?quantities=${encodeURIComponent(JSON.stringify(quantities))}`;
  }

  // --- Presentation helpers derived from the product name ---
  const PLACES = [['Sukkerbiten', /sukkerbiten|fjordtur/i], ['Langkaia', /langkaia/i],
    ['Sagene', /sagene/i], ['Kroloftet', /kroloftet/i], ['Hvervenbukta', /hvervenbukta/i],
    ['Storgata', /storgata/i], ['Grefsenkollen', /grefsenkollen/i]];
  const placeOf = name => PLACES.find(([, re]) => re.test(name))?.[0] || 'Andre';
  const kindOf = name => /naken/i.test(name) ? 'Naken'
    : /ritual|meditasjon|pirtis/i.test(name) ? 'Ritual'
    : /fjordtur|student|senior|familie|queer/i.test(name) ? 'Spesial' : 'Felles';

  function pricesOf(m) {
    const list = (m.discounts || []).filter(d => !d.hiddenWithoutMembership && !d.adminPriceOnly);
    const kr = d => d && Number(d.price) / 100;
    return {
      member: kr(list.find(d => /^\s*medlem/i.test(d.name))),
      regular: kr(list.find(d => /voksen|ikke|^student/i.test(d.name))) ?? m.price / 100,
    };
  }

  async function loadSaunas() {
    const groups = await getMany('bookingManifestGroups', GROUPS, ['columns']);
    const ids = [...new Set(groups.flatMap(g => (g.columns || []).flatMap(c => c.manifests.map(x => x.manifestId))))];
    if (!ids.length) throw new Error('Fant ingen badstuer');
    return (await getMany('bookingManifests', ids, FIELDS))
      .filter(m => m.enabled && !m.archived)
      .map(m => {
        const name = m.name.trim().replace(/\s+/g, ' ');
        return { ...m, name, place: placeOf(name), kind: kindOf(name), prices: pricesOf(m) };
      });
  }

  // Returns the saunas with raw days. Slots are computed at render time so cutoffs stay correct.
  async function load() {
    const saunas = await loadSaunas();
    const today = iso(osloNow());
    const results = await Promise.allSettled(saunas.map(async m =>
      ({ ...m, days: await getDays(m.parentProduct?.id || m.id, today, addDays(today, 22)) })));
    const ok = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!ok.length) throw results[0].reason;
    return { saunas: ok, failed: saunas.filter((_, i) => results[i].status === 'rejected').map(m => m.name) };
  }

  globalThis.Badstu = { load, slotsFor, bookingUrl, checkoutUrl, osloNow, iso, addDays, clock, midnight };
})();
