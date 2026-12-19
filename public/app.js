(() => {
  const { load, slotsFor, bookingUrl, checkoutUrl, osloNow, iso, addDays, clock, midnight } = Badstu;
  const $ = id => document.getElementById(id);
  const WHEN = { Alle: [0, 24], Morgen: [0, 10], Dag: [10, 16], Kveld: [16, 24] };
  const TICKETS = { Ordinær: 'regular', Medlem: 'member', Månedskort: 'monthly' };
  const KINDS = ['Felles', 'Naken', 'Ritual', 'Spesial'];
  const MAX_PEOPLE = 10, STALE = 2 * 6e4, REFRESH = 5 * 6e4;

  const state = { people: 1, when: 'Alle', ticket: 'Ordinær', places: [], kinds: [], full: false };
  try { Object.assign(state, JSON.parse(localStorage.getItem('badstu-filters'))); } catch {}
  if (!WHEN[state.when]) state.when = 'Alle';

  if (!TICKETS[state.ticket]) state.ticket = 'Ordinær';

  let data = null, date = null, loadedAt = 0, loading = false, error = '';

  // Elements are built with textContent, so names from the API are never parsed as HTML.
  function el(tag, props = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) k in n ? n[k] = v : n.setAttribute(k, v);
    n.append(...children.filter(c => c != null && c !== ''));
    return n;
  }
  const label = (d, opts) => new Intl.DateTimeFormat('nb-NO', { timeZone: 'UTC', ...opts }).format(midnight(d));
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function view() {
    const now = osloNow(), today = iso(now), [from, to] = WHEN[state.when];
    const dates = Array.from({ length: 23 }, (_, i) => addDays(today, i));
    const byDate = new Map(dates.map(d => [d, []]));
    for (const s of data?.saunas || []) {
      if (state.places.length && !state.places.includes(s.place)) continue;
      if (state.kinds.length && !state.kinds.includes(s.kind)) continue;
      for (const day of s.days) {
        if (!byDate.has(day.date)) continue;
        const slots = slotsFor(s, day, now).filter(x => x.time >= from && x.time < to);
        if (slots.length) byDate.get(day.date).push({ sauna: s, slots });
      }
    }
    const hits = d => byDate.get(d).reduce((n, g) => n + g.slots.filter(x => x.free >= state.people).length, 0);
    return { today, dates, byDate, counts: new Map(dates.map(d => [d, hits(d)])) };
  }

  function toggles(box, names, isOn, onClick) {
    if (box.childElementCount !== names.length) {
      box.replaceChildren(...names.map(n => el('button', { type: 'button', textContent: n })));
    }
    [...box.children].forEach((b, i) => {
      b.textContent = names[i];
      b.setAttribute('aria-pressed', isOn(names[i]));
      b.onclick = () => { onClick(names[i]); changed(); };
    });
  }
  const flip = (key, v) => {
    state[key] = state[key].includes(v) ? state[key].filter(x => x !== v) : [...state[key], v];
  };

  function renderFilters() {
    $('people').textContent = count(state.people, 'plass', 'plasser');
    $('fewer').disabled = state.people <= 1;
    $('more').disabled = state.people >= MAX_PEOPLE;
    $('full').checked = state.full;
    toggles($('when'), Object.keys(WHEN), n => state.when === n, n => { state.when = n; });
    toggles($('ticket'), Object.keys(TICKETS), n => state.ticket === n, n => { state.ticket = n; });
    const places = [...new Set([...(data?.saunas || []).filter(s => s.days.some(d => d.slots?.length)).map(s => s.place), ...state.places])]
      .sort((a, b) => (a === 'Andre') - (b === 'Andre') || a.localeCompare(b, 'nb'));
    toggles($('places'), places, n => state.places.includes(n), n => flip('places', n));
    toggles($('kinds'), KINDS, n => state.kinds.includes(n), n => flip('kinds', n));
  }

  function renderDays(v) {
    const box = $('days'), max = Math.max(1, ...v.counts.values());
    if (box.firstChild?.dataset.date !== v.dates[0]) {
      box.replaceChildren(...v.dates.map(d => {
        const b = el('button', { type: 'button' },
          el('small', { textContent: d === v.today ? 'i dag' : label(d, { weekday: 'short' }).replace('.', '') }),
          el('b', { textContent: Number(d.slice(8)) }),
          el('small', { textContent: label(d, { month: 'short' }).replace('.', '') }),
          el('span', { className: 'bar' }, el('i')));
        b.dataset.date = d;
        b.onclick = () => pick(d);
        return b;
      }));
    }
    for (const b of box.children) {
      const d = b.dataset.date, n = v.counts.get(d);
      b.classList.toggle('none', !!data && n === 0);
      b.setAttribute('aria-label', label(d, { weekday: 'long', day: 'numeric', month: 'long' }) + (data ? `, ${count(n, 'ledig tid', 'ledige tider')}` : ''));
      d === date ? b.setAttribute('aria-current', 'date') : b.removeAttribute('aria-current');
      b.querySelector('i').style.width = n ? Math.max(12, n / max * 100) + '%' : '0';
    }
  }

  function slotNode(sauna, s) {
    const ok = s.free >= state.people;
    const text = s.free === 0 ? 'fullt' : `${s.free} ${s.free === 1 ? 'ledig' : 'ledige'}`;
    const node = el(ok ? 'a' : 'div', { className: 'slot' + (!ok ? ' gone' : s.free <= 4 && s.free < s.capacity / 2 ? ' few' : '') },
      el('b', { textContent: clock(s.time) }), el('span', { textContent: text }),
      s.onlyMembers ? el('em', { textContent: 'Kun medlemmer' }) : null,
      s.message ? el('em', { textContent: s.message[0] + s.message.slice(1).toLowerCase() }) : null);
    if (ok) {
      const pay = checkoutUrl(sauna, s, TICKETS[state.ticket], state.people);
      Object.assign(node, { href: pay || bookingUrl(sauna, s.date) + '/' + clock(s.time), target: '_blank', rel: 'noopener',
        title: `${clock(s.time)}–${clock(s.time + s.length)}. ${pay ? 'Rett til betaling' : 'Velg billett hos Oslo Badstuforening'}` });
    }
    return node;
  }

  function saunaNode({ sauna: s, slots }) {
    const { member, regular } = s.prices;
    const info = [member != null && `Medlem ${member} kr`, regular != null && `${member != null ? 'ellers ' : ''}${regular} kr`,
      state.people > s.maxOrderSize && `maks ${s.maxOrderSize} per bestilling`].filter(Boolean).join(', ');
    return el('article', { className: 'sauna' },
      el('header', {}, el('h3', {}, el('a', { href: bookingUrl(s, date), target: '_blank', rel: 'noopener', title: 'Info og alle billettyper', textContent: s.name })), el('p', { textContent: info })),
      el('div', { className: 'slots' }, ...slots.map(x => slotNode(s, x))));
  }

  function emptyNode(v) {
    const next = v.dates.find(d => d > date && v.counts.get(d)) || v.dates.find(d => v.counts.get(d));
    const box = el('div', { className: 'empty' }, el('p', { textContent: next ? 'Ingen ledige tider passer denne dagen.' : 'Ingen ledige tider passer filtrene.' }));
    if (next) box.append(el('button', { type: 'button', textContent: 'Gå til ' + label(next, { weekday: 'long', day: 'numeric', month: 'long' }), onclick: () => pick(next) }));
    else box.append(el('button', { type: 'button', textContent: 'Nullstill filtre', onclick: () => {
      Object.assign(state, { people: 1, when: 'Alle', places: [], kinds: [] }); changed();
    } }));
    return box;
  }

  function render() {
    const v = view();
    if (data && !date) date = v.dates.find(d => v.counts.get(d)) || v.today;
    if (date && date < v.today) date = v.today;
    renderFilters();
    renderDays(v);
    $('refresh').textContent = loading ? 'Oppdaterer …' : loadedAt ? '↻ Oppdatert ' + new Date(loadedAt).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' }) : 'Oppdater';
    const problem = error || (data?.failed.length ? 'Fikk ikke hentet: ' + data.failed.join(', ') : '');
    $('error').hidden = !problem;
    $('error').textContent = problem;
    if (!data) {
      $('title').textContent = loading ? 'Henter ledige tider …' : '';
      $('list').replaceChildren(...(loading ? [1, 2, 3].map(() => el('div', { className: 'skeleton' })) : []));
      return;
    }
    const n = v.counts.get(date);
    $('title').textContent = label(date, { weekday: 'long', day: 'numeric', month: 'long' });
    $('summary').textContent = n ? count(n, 'ledig tid', 'ledige tider') : '';
    const groups = v.byDate.get(date)
      .map(g => ({ ...g, slots: state.full ? g.slots : g.slots.filter(s => s.free >= state.people) }))
      .filter(g => g.slots.length);
    $('list').replaceChildren(...(n ? [] : [emptyNode(v)]), ...groups.map(saunaNode));
  }

  function pick(d) {
    date = d;
    render();
    const b = $('days').querySelector('[aria-current]'), box = $('days');
    box.scrollTo({ left: b.offsetLeft - (box.clientWidth - b.offsetWidth) / 2,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function changed() {
    try { localStorage.setItem('badstu-filters', JSON.stringify(state)); } catch {}
    render();
  }
  async function refresh() {
    if (loading) return;
    loading = true; render();
    try { data = await load(); loadedAt = Date.now(); error = ''; }
    catch (e) {
      console.error(e);
      error = data ? 'Fikk ikke oppdatert. Tidene under kan være utdaterte.' : 'Fikk ikke hentet ledige tider. Sjekk nettet og prøv igjen med «Oppdater».';
    }
    loading = false; render();
  }

  $('fewer').onclick = () => { state.people--; changed(); };
  $('more').onclick = () => { state.people++; changed(); };
  $('full').onchange = e => { state.full = e.target.checked; changed(); };
  $('refresh').onclick = refresh;
  // Reload gently: every five minutes while visible, or on return if the data is stale.
  setInterval(() => { if (document.hidden) return; Date.now() - loadedAt > REFRESH ? refresh() : render(); }, 6e4);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - loadedAt > STALE) refresh(); });
  refresh();
})();
