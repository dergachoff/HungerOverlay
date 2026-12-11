import { itemsToKeep, keepTab, badgeMap } from './keep.js';
import { renderQuestMap } from './questmap.js';
import { itemPin } from '../questMarkers.js';
import { initJournal } from './journal.js';
import { initUpdates } from './updates.js';

const $ = (id) => document.getElementById(id);
let records = [];
let byPath = new Map();
let activeSection = null;
const history = [];

// Tiny element helper: h('li', { class: 'x', onclick }, 'text', child, …)
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== '').map((k) => (k instanceof Node ? k : String(k))));
  return el;
}
// Local copy of a record's picture (served by main from data/images); hides itself if not downloaded.
function pic(r, cls) {
  if (!r?.image) return null;
  return h('img', { class: cls, src: `hoimg://local/?p=${encodeURIComponent(r.image)}`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() });
}
const pathOf = (url) => (url ? new URL(url, 'https://hunger-companion.com').pathname.replace(/\/$/, '') : null);

// Tabs
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'map') renderMap({ fresh: true });
  }),
);

// Search
async function loadDb() {
  const db = await window.overlay.getDb();
  if (!db) {
    $('db-status').textContent = 'No data yet: data/db.json is missing.';
    return;
  }
  records = Object.values(db.sections).flat();
  byPath = new Map(records.map((r) => [pathOf(r.url), r]));
  $('db-status').textContent = `${records.length} entries · data from ${new Date(db.generatedAt).toLocaleDateString()}`;
  $('filters').replaceChildren(
    ...Object.keys(db.sections).map((s) =>
      h('button', {
        onclick: () => {
          activeSection = activeSection === s ? null : s;
          [...$('filters').children].forEach((c) => c.classList.toggle('on', c.textContent === activeSection));
          render();
        },
      }, s),
    ),
  );
  render();
}

function render() {
  const q = $('q').value.trim().toLowerCase();
  // Nothing typed or picked: an A–Z list of all 1400 entries says nothing, so ask instead.
  if (!q && !activeSection) {
    $('results').replaceChildren(h('li', { class: 'hint' }, 'Type a name, or pick a category above.'));
    return;
  }
  const hits = records
    .filter((r) => (!activeSection || r.section === activeSection) && (!q || r.title.toLowerCase().includes(q)))
    .sort((a, b) => (q ? a.title.toLowerCase().indexOf(q) - b.title.toLowerCase().indexOf(q) : 0) || a.title.localeCompare(b.title))
    .slice(0, 200);
  $('results').replaceChildren(
    ...hits.map((r) =>
      h('li', { onclick: () => showDetail(r) },
        h('span', { class: `res-name ${r.rarity ? `r-${r.rarity}` : ''}` }, pic(r, 'res-ico'), r.title),
        h('span', { class: 'sec' }, r.section),
      ),
    ),
  );
}
$('q').addEventListener('input', render);

// Detail view
function money(p) {
  if (!p) return null;
  const parts = p.parts ?? [p];
  return h('span', {}, ...parts.map((c, i) => [i ? ' ' : '', h('span', { class: `coin-${c.coin}` }, `${c.amount} ${c.coin ?? ''}`.trim())]).flat());
}
function oddsText(o) {
  if (!o) return null;
  if (o.guaranteed) return 'guaranteed';
  return o.pct != null ? `${o.pct}%` : o.oneIn != null ? `1/${o.oneIn}` : null;
}
// Link to another record if we have it, otherwise plain text.
function ref(name, href, cls) {
  const target = byPath.get(pathOf(href));
  return target ? h('a', { class: cls, onclick: () => showDetail(target) }, name) : h('span', { class: cls }, name);
}

function entryRow(e) {
  if (e.type === 'recipe') {
    const mats = e.inputs.map((m, i) => [i ? ' + ' : '', ref(`${m.name} ${m.qty ?? ''}`.trim(), m.href)]);
    return h('li', {}, h('span', {}, ref(e.name, e.href), h('small', {}, ...mats.flat(), e.info?.[0] ? ` · ${e.info[0]}` : '')));
  }
  return h('li', {},
    h('span', {}, ref(e.name, e.href, e.rarity ? `r-${e.rarity}` : null), e.sub ? h('small', {}, e.sub) : null),
    h('span', { class: 'v' }, oddsText(e.odds) ?? e.qty ?? '', e.price ? money(e.price) : null),
  );
}

const CAP = 8;
function block(title, entries) {
  const list = h('ul', { class: 'rows' });
  const fill = (n) => list.replaceChildren(...entries.slice(0, n).map(entryRow));
  fill(CAP);
  const more = entries.length > CAP ? h('button', { class: 'more', onclick: (e) => { fill(entries.length); e.target.remove(); } }, `Show all ${entries.length}`) : null;
  return [h('h4', {}, `${title} (${entries.length})`), list, more];
}

function questChain(r) {
  const prev = r.after ? records.find((q) => q.section === 'quests' && q.id === r.after) : null;
  const next = records.filter((q) => q.section === 'quests' && q.after === r.id);
  if (!prev && !next.length) return null;
  return h('div', { class: 'chain' },
    h('h3', {}, 'Quest chain'),
    prev ? h('div', {}, 'After: ', ref(prev.title, prev.url)) : h('div', { class: 'meta' }, 'Start of chain'),
    next.length ? h('div', {}, 'Unlocks: ', ...next.map((q, i) => [i ? ', ' : '', ref(q.title, q.url)]).flat()) : null,
  );
}

function questDetails(r) {
  if (r.section !== 'quests') return null;
  return [
    r.location || r.map ? h('div', { class: 'meta' }, [r.location, r.map && `map: ${r.map.replace(/-/g, ' ')}`].filter(Boolean).join(' · ')) : null,
    progress && prefs.character ? h('div', { class: 'quest-actions' },
      h('span', { class: 'meta' }, doneSet().has(r.id) ? `✓ Done by ${prefs.character}` : `Not done by ${prefs.character}`),
      h('button', { onclick: () => markDone(r.id, !doneSet().has(r.id)) }, doneSet().has(r.id) ? 'Mark not done' : '✓ Mark done'),
      h('button', { onclick: (e) => { togglePin(r.id); e.target.textContent = pinnedIds().includes(r.id) ? '★ Pinned' : '☆ Pin'; } }, pinnedIds().includes(r.id) ? '★ Pinned' : '☆ Pin'),
    ) : null,
    r.objectives?.length ? [h('h3', {}, 'Objectives'), objectiveList(r)] : null,
    r.rewards?.length ? [h('h3', {}, 'Rewards'), h('ul', { class: 'rows' }, ...r.rewards.map(entryRow))] : null,
  ];
}

function showDetail(r, push = true) {
  if (push && current) history.push(current);
  current = r;
  if (!history.length && push) originTab = [...document.querySelectorAll('.tab')].find((t) => !t.hidden && t.id !== 'detail')?.id ?? 'tab-search';
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== 'detail'));
  const facts = Object.entries(r.facts ?? {});
  const meta = [r.kind, r.rarity, r.giverName && `from ${r.giverName}`, r.type, r.difficulty].filter(Boolean).join(' · ');
  $('detail-body').replaceChildren(...[
    pic(r, 'detail-img'),
    h('h2', { class: r.rarity ? `r-${r.rarity}` : null }, r.title),
    meta ? h('div', { class: 'meta' }, meta) : null,
    r.lore ? h('p', { class: 'lore' }, r.lore) : null,
    facts.length ? h('dl', { class: 'facts' }, ...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, typeof v === 'object' && v ? money(v) : String(v ?? '—'))])) : null,
    r.highlights?.length ? h('ul', { class: 'highlights' }, ...r.highlights.map((t) => h('li', {}, t))) : null,
    questDetails(r),
    mapPinBar(r),
    r.section === 'quests' ? questChain(r) : null,
    ...(r.essentials ?? []).map((ec) => [
      h('h3', {}, ec.heading),
      ec.text ? h('p', {}, ec.text) : null,
      ec.rows?.length ? h('ul', { class: 'rows' }, ...ec.rows.map((row) => h('li', {}, h('span', {}, row.title, row.detail ? h('small', {}, row.detail) : null), h('span', { class: 'v' }, oddsText(row.odds) ?? (row.price ? money(row.price) : row.value ?? ''))))) : null,
      ec.links?.length ? h('ul', { class: 'rows' }, ...ec.links.map(entryRow)) : null,
    ]).flat(),
    ...Object.entries(r.tabs ?? {}).map(([tab, blocks]) => [h('h3', {}, tab), ...Object.entries(blocks).flatMap(([t, es]) => block(t, es))]).flat(),
  ].flat(Infinity).filter((k) => k != null && k !== ''));
  $('detail-body').scrollTop = 0;
}
let current = null;
let originTab = 'tab-search';

$('back').addEventListener('click', () => {
  const prev = history.pop();
  if (prev) return showDetail(prev, false);
  current = null;
  $('detail').hidden = true;
  $(originTab).hidden = false;
  if (originTab === 'tab-progress') renderProgress();
});
$('open-site').addEventListener('click', () => current && window.overlay.openExternal(current.url));
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => { history.length = 0; current = null; }));

// Progress: decoded per character by the main process (src/progress.js).
let progress = null;
let prefs = { character: null, pinned: {}, stock: {}, mapPins: [], mapHidden: [], minChance: 0.1 };
const char = () => (progress && prefs.character && progress.characters[prefs.character]) || null;
const doneSet = () => new Set(char()?.done ?? []);
const objSet = () => new Set(char()?.objDone ?? []);
const quests = () => records.filter((r) => r.section === 'quests');
const pinnedIds = () => [...new Set([...(prefs.pinned[prefs.character] ?? []), ...(char()?.tracked ?? [])])];

function togglePin(id) {
  if (!prefs.character) return;
  const list = new Set(prefs.pinned[prefs.character] ?? []);
  list.has(id) ? list.delete(id) : list.add(id);
  prefs.pinned = { ...prefs.pinned, [prefs.character]: [...list] };
  window.overlay.setPrefs(prefs);
  renderProgress();
}

// Map Pin: show a container's spots, or where an item can be found, on the Map tab and the
// in-game map. The pin is the container's slug, or 'item:<slug>' for items and gathering
// (record ids are the same slugs as in the points files; src/questMarkers.js).
const mapPinned = (id) => prefs.mapPins.includes(id);
function toggleMapPin(id) {
  prefs.mapPins = mapPinned(id) ? prefs.mapPins.filter((x) => x !== id) : [...prefs.mapPins, id];
  window.overlay.setPrefs(prefs);
}
function mapPinBar(r) {
  let pin, summary;
  const count = (spots) => Object.values(spots ?? {}).reduce((a, s) => a + s.length, 0);
  if (r.section === 'containers') {
    pin = r.id;
    const n = count(questMarkers?.containers?.[r.id]?.spots);
    summary = n ? `${n} spots` : '';
  } else if (r.section === 'items' || r.section === 'gathering') {
    pin = itemPin(r.id);
    const e = questMarkers?.items?.[r.id];
    const n = count(e?.spots);
    const d = e?.drops.length ?? 0;
    const likely = e?.drops.filter((x) => x.chance >= prefs.minChance).length ?? 0; // the maps' drop filter
    summary = [n && `${n} spots`, d && `in ${d} container${d === 1 ? '' : 's'} (${likely} at ≥ ${Math.round(prefs.minChance * 100)} %)`].filter(Boolean).join(' · ');
  } else return null;
  const label = () => (mapPinned(pin) ? '📍 On the map' : '📍 Map Pin');
  const btn = h('button', { class: 'map-pin', disabled: !summary || null, title: summary ? 'Show where it is on the Map tab and the in-game map' : 'Not found on any map',
    onclick: () => { toggleMapPin(pin); btn.textContent = label(); btn.classList.toggle('on', mapPinned(pin)); } }, label());
  btn.classList.toggle('on', mapPinned(pin));
  return h('div', { class: 'quest-actions' }, btn, summary ? h('span', { class: 'meta' }, summary) : null);
}

function objectiveList(q) {
  const od = objSet();
  return h('ol', { class: 'rows objectives' }, ...(q.objectives ?? []).map((o) => {
    const ok = o.key && od.has(o.key);
    return h('li', { class: ok ? 'ok' : null },
      h('span', {}, o.text, o.best && !ok ? h('small', {}, 'Best from ', ref(o.best.name, o.best.href), o.best.odds ? ` · ${String(o.best.odds).replace(/^1\/([\d.]+)$/, (_, n) => `1 in ${Math.round(n)}`)}` : '') : null),
      h('span', { class: 'v' }, ok ? '✓' : o.type ?? ''),
    );
  }));
}

function questRow(q, extra) {
  return h('li', {},
    h('span', {}, h('a', { onclick: () => showDetail(q) }, q.title), h('small', {}, [q.giverName, q.difficulty, extra].filter(Boolean).join(' · '))),
    h('button', { class: 'pin', title: 'Mark done', onclick: () => markDone(q.id, true) }, '✓'),
    h('button', { class: 'pin', title: 'Pin to the top', onclick: () => togglePin(q.id) }, pinnedIds().includes(q.id) ? '★' : '☆'),
  );
}

// Hand marking (src/journal/progress.js); main sends progress:updated, which reloads.
async function markDone(id, done) {
  await window.overlay.markQuest(id, done);
  if (current?.id === id) showDetail(current, false);
}

function renderProgress() {
  const box = $('progress');
  if (!progress || !Object.keys(progress.characters).length) {
    box.replaceChildren(h('p', { class: 'muted' }, 'Nothing imported yet.'));
    renderKeep();
    return;
  }
  const names = Object.keys(progress.characters);
  if (!prefs.character || !progress.characters[prefs.character]) {
    prefs.character = names.sort((a, b) => progress.characters[b].done.length - progress.characters[a].done.length)[0];
    window.overlay.setPrefs(prefs); // Journal syncs go to this character
  }
  renderKeep(); // after the character is known
  const all = quests();
  const done = doneSet();
  const byId = new Map(all.map((q) => [q.id, q]));
  const available = all.filter((q) => !done.has(q.id) && (!q.after || done.has(q.after)));
  const story = available.filter((q) => q.type !== 'Standalone');
  const side = available.filter((q) => q.type === 'Standalone');
  const pins = pinnedIds().map((id) => byId.get(id)).filter((q) => q && !done.has(q.id));
  const givers = {};
  for (const q of all) (givers[q.giverName ?? q.giver] ??= [0, 0])[1]++, done.has(q.id) && givers[q.giverName ?? q.giver][0]++;

  const select = h('select', { onchange: (e) => { prefs.character = e.target.value; window.overlay.setPrefs(prefs); renderProgress(); } },
    ...names.map((n) => h('option', { value: n, ...(n === prefs.character ? { selected: '' } : {}) }, `${n[0].toUpperCase()}${n.slice(1)} · ${progress.characters[n].done.length} done`)));

  box.replaceChildren(...[
    h('div', { class: 'prog-head' }, select, h('span', { class: 'muted' }, `${done.size}/${all.length} quests` + (progress.importedAt ? ` · updated ${new Date(progress.importedAt).toLocaleDateString()}` : ''))),
    h('h3', {}, 'Pinned'),
    pins.length
      ? pins.map((q) => h('div', { class: 'pinned' }, h('ul', { class: 'rows' }, questRow(q, q.location)), objectiveList(q)))
      : h('p', { class: 'muted' }, 'Pin quests with ☆ to keep their objectives here while you play.'),
    h('h3', {}, `Available now (${story.length})`),
    h('ul', { class: 'rows' }, ...story.map((q) => questRow(q, q.after ? null : 'start'))),
    side.length ? [h('h3', {}, `Standalone & repeatable (${side.length})`), h('ul', { class: 'rows' }, ...side.map((q) => questRow(q)))] : null,
    h('h3', {}, 'By quest giver'),
    h('ul', { class: 'rows' }, ...Object.entries(givers).sort().map(([g, [d, t]]) => h('li', {}, h('span', {}, g), h('span', { class: 'v' }, `${d}/${t}`)))),
  ].flat(Infinity).filter(Boolean));
}

// Items to keep
let keepTabSel = 'all';
const KEEP_TABS = [['all', 'All'], ['pinned', 'Pinned'], ['story', 'Story'], ['repeat', 'Repeatables']];
const stockOf = (path) => prefs.stock[prefs.character]?.[path] ?? 0;
function setStock(path, n) {
  const mine = { ...(prefs.stock[prefs.character] ?? {}), [path]: Math.max(0, n) };
  prefs.stock = { ...prefs.stock, [prefs.character]: mine };
  window.overlay.setPrefs(prefs);
  publishBadges();
}

// 📍 on a Keep tile: shows the item on the Map tab and the in-game map. Toggles in place,
// so several items can be pinned in a row.
function pinButton(pin) {
  const btn = h('button', { class: 'keep-pin', onclick: () => { toggleMapPin(pin); paint(); } }, '📍');
  const paint = () => {
    btn.classList.toggle('on', mapPinned(pin));
    btn.title = mapPinned(pin) ? 'On the map · click to remove' : 'Show where to find it on the map';
  };
  paint();
  return btn;
}

// The in-game markers show the Items to keep state of the current character (all quests).
let lastKeep = null;
const publishBadges = () => window.overlay.setBadges(lastKeep ? badgeMap(lastKeep, stockOf) : {});

function renderKeep() {
  const grid = $('keep-grid');
  if (!records.length) return;
  if (!char()) {
    $('keep-tabs').replaceChildren();
    grid.replaceChildren();
    $('keep-status').replaceChildren('Sync your quests first; this list fills itself from them. ',
      h('button', { onclick: () => document.querySelector('[data-tab="progress"]').click() }, 'Go to Quests'));
    lastKeep = null;
    publishBadges();
    return;
  }
  const items = records.filter((r) => r.section === 'items');
  const keep = itemsToKeep({ quests: quests(), items, done: char().done, objDone: char().objDone, pinned: pinnedIds() });
  lastKeep = keep;
  publishBadges();
  $('keep-tabs').replaceChildren(...KEEP_TABS.map(([id, label]) =>
    h('button', { class: id === keepTabSel ? 'on' : null, onclick: () => { keepTabSel = id; renderKeep(); } }, `${label} ${keepTab(keep, id).length}`)));

  const q = $('keep-q').value.trim().toLowerCase();
  const hide = $('keep-hide').checked;
  // Items for pinned quests first, then story, then repeatables (the in-game badge order).
  const rank = (e) => (e.quests.some((x) => x.pinned) ? 0 : e.quests.some((x) => x.group === 'story') ? 1 : 2);
  const rows = keepTab(keep, keepTabSel)
    .map((e) => ({ ...e, item: byPath.get(e.path) }))
    .filter((e) => e.item && (!q || e.item.title.toLowerCase().includes(q)) && (!hide || stockOf(e.path) < e.need))
    .sort((a, b) => rank(a) - rank(b) || a.item.title.localeCompare(b.item.title));

  grid.replaceChildren(...rows.map((e) => {
    const count = h('b', {}, '');
    const tile = h('div', { class: `keep-tile r-${e.item.rarity ?? 'common'}`, title: e.quests.map((x) => `${x.title}: ${x.qty}`).join('\n') });
    const paint = () => {
      const have = stockOf(e.path);
      count.textContent = `${have}/${e.need}`;
      tile.classList.toggle('complete', have >= e.need);
    };
    const step = (d) => (ev) => { setStock(e.path, stockOf(e.path) + d * (ev.shiftKey ? 5 : 1)); paint(); };
    const pin = itemPin(e.item.id);
    tile.append(
      questMarkers?.items?.[e.item.id] ? pinButton(pin) : '',
      h('a', { class: 'keep-name', onclick: () => showDetail(e.item) }, e.item.title),
      h('div', { class: 'keep-art', onclick: () => showDetail(e.item) }, pic(e.item)),
      h('div', { class: 'keep-q' }, e.quests.length === 1 ? e.quests[0].title : `${e.quests.length} quests`),
      h('div', { class: 'keep-count' }, h('button', { onclick: step(-1), title: 'Shift: −5' }, '−'), count, h('button', { onclick: step(1), title: 'Shift: +5' }, '+')),
    );
    paint();
    return tile;
  }));
  // The footer is the key to the badges these items get on the game's inventory screens (src/markers/badges.js).
  $('keep-status').replaceChildren(...(rows.length
    ? ['In the game: ', ...[['pinned', '★ n', 'pinned'], ['story', 'n', 'story'], ['repeat', 'R n', 'repeatable'], ['done', '✓', 'enough']]
      .flatMap(([k, b, what]) => [h('span', { class: `keep-badge ${k}` }, b), ` ${what}  `])]
    : [q || hide ? 'No items match.' : 'Your open quests need nothing to keep.']));
}
$('keep-q').addEventListener('input', renderKeep);
$('keep-hide').addEventListener('change', renderKeep);

async function loadProgress() {
  progress = await window.overlay.getProgress();
  renderProgress();
  questMarkers = await window.overlay.getQuestMarkers();
  renderKeep(); // its 📍 buttons need the markers
  if (!$('tab-map').hidden) renderMap();
}
$('import').addEventListener('click', async () => {
  $('import').disabled = true;
  await window.overlay.importProgress();
  $('import').disabled = false;
  renderMapsStatus();
});

// Map tab (src/overlay/questmap.js): markers for pinned/tracked quests.
let questMarkers = null;
function renderMap({ fresh = false } = {}) {
  const pin = (id) => { toggleMapPin(id); renderMap(); };
  const needed = [...(lastKeep ?? [])].filter(([path, e]) => stockOf(path) < e.need).map(([path]) => byPath.get(path)?.id).filter(Boolean);
  renderQuestMap($('questmap'), { data: questMarkers, pinned: pinnedIds(), done: doneSet(), mapPins: prefs.mapPins, onUnpin: pin, onPin: pin, needed, fresh,
    hidden: prefs.mapHidden, onHide: (slug) => {
      prefs.mapHidden = prefs.mapHidden.includes(slug) ? prefs.mapHidden.filter((x) => x !== slug) : [...prefs.mapHidden, slug];
      window.overlay.setPrefs(prefs);
      renderMap();
    },
    minChance: prefs.minChance, onChance: (c) => { prefs.minChance = c; window.overlay.setPrefs(prefs); renderMap(); } });
}

// Which maps still need a visit in the Quest Tracker for their quest markers.
async function renderMapsStatus() {
  const saved = new Set(await window.overlay.getMaps());
  const all = [...new Set(quests().map((q) => q.map).filter(Boolean))].sort();
  const missing = all.filter((m) => !saved.has(m));
  const name = (m) => m.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  $('maps-status').textContent = !all.length
    ? ''
    : `Quest markers saved for ${all.length - missing.length}/${all.length} maps` + (missing.length ? ` · still to open: ${missing.map(name).join(', ')}` : '.');
}
window.overlay.onProgressUpdated(loadProgress);

// Window controls & settings
$('hide').addEventListener('click', () => window.overlay.hide());
$('quit').addEventListener('click', () => window.overlay.quit());
$('opacity').addEventListener('input', (e) => window.overlay.setOpacity(e.target.value));
$('clickthrough').addEventListener('change', (e) => window.overlay.setClickThrough(e.target.checked));
window.overlay.onClickThrough((on) => {
  $('ct-badge').hidden = !on;
  $('clickthrough').checked = on;
});

// Teach: name the icons the markers couldn't recognise (data/icons/inbox). Opened from Settings.
const showTab = (id) => document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== id));
const itemByTitle = () => new Map(records.filter((r) => r.section === 'items').map((r) => [r.title.toLowerCase(), r]));
async function teachImg(folder, file) {
  const img = h('img', { class: 'teach-img', alt: '' });
  window.overlay.teachImage(folder, file).then((src) => src && (img.src = src));
  return img;
}
async function renderTeach() {
  const { inbox, learned } = await window.overlay.teachList();
  $('teach-open').textContent = inbox.length ? `Teach icons (${inbox.length} to name)` : 'Teach icons';
  if ($('tab-teach').hidden) return;
  const items = records.filter((r) => r.section === 'items');
  $('teach-items').replaceChildren(...items.map((r) => h('option', { value: r.title })));
  const titles = itemByTitle();
  $('teach-inbox').replaceChildren(
    ...(inbox.length ? await Promise.all(inbox.map(async (file) => {
      const input = h('input', { type: 'search', list: 'teach-items', placeholder: 'Item name…', autocomplete: 'off' });
      const save = async () => {
        const r = titles.get(input.value.trim().toLowerCase());
        if (!r) {
          input.classList.add('bad');
          input.title = 'Pick a name from the list';
          return;
        }
        await window.overlay.teachLabel(file, pathOf(r.url));
      };
      input.addEventListener('keydown', (e) => e.key === 'Enter' && save());
      input.addEventListener('input', () => input.classList.remove('bad'));
      return h('div', { class: 'teach-tile' }, await teachImg('inbox', file), input,
        h('div', { class: 'teach-actions' }, h('button', { class: 'primary', onclick: save }, 'Save'), h('button', { onclick: () => window.overlay.teachIgnore(file) }, 'Not an item')));
    })) : [h('p', { class: 'muted' }, 'Nothing to name. New icons are collected while markers are on and a menu is open.')]),
  );
  $('teach-learned-title').textContent = `Taught (${learned.length})`;
  $('teach-learned').replaceChildren(...(await Promise.all(learned.map(async (l) => {
    const r = byPath.get(l.path);
    return h('div', { class: 'teach-tile' }, await teachImg('learned', l.file), h('span', {}, r?.title ?? l.path),
      h('div', { class: 'teach-actions' }, h('button', { title: 'Wrong name: put it back to be named again', onclick: () => window.overlay.teachUnlearn(l.file) }, 'Forget')));
  }))));
}
$('teach-open').addEventListener('click', () => {
  showTab('tab-teach');
  renderTeach();
});
$('teach-back').addEventListener('click', () => showTab('tab-settings'));
window.overlay.onTeachChanged(renderTeach);

// In-game markers (src/markers): on/off and which item states get a badge.
const MARKER_KINDS = ['pinned', 'story', 'repeat', 'done'];
async function initMarkers() {
  const m = await window.overlay.getMarkers();
  $('markers-on').checked = m.enabled;
  $('markers-collect').checked = m.collect;
  $('markers-status').textContent = m.message;
  for (const k of MARKER_KINDS) $(`markers-${k}`).checked = m.kinds[k];
  const send = () =>
    window.overlay.setMarkers({
      enabled: $('markers-on').checked,
      collect: $('markers-collect').checked,
      kinds: Object.fromEntries(MARKER_KINDS.map((k) => [k, $(`markers-${k}`).checked])),
    });
  $('markers-on').addEventListener('change', send);
  $('markers-collect').addEventListener('change', send);
  for (const k of MARKER_KINDS) $(`markers-${k}`).addEventListener('change', send);
  window.overlay.onMarkersState((st) => {
    $('markers-on').checked = st.enabled;
    $('markers-status').textContent = st.message;
  });
}

(async () => {
  const s = await window.overlay.getState();
  $('opacity').value = s.opacity;
  $('clickthrough').checked = s.clickThrough;
  $('hotkeys').replaceChildren(...[[s.hotkeys.toggle, 'Show or hide the overlay'], [s.hotkeys.clickThrough, 'Click-through on or off'], [s.hotkeys.markers, 'In-game markers on or off']]
    .flatMap(([k, what]) => [h('kbd', {}, k.replace('Control', 'Ctrl').replace(/\+/g, ' + ')), h('span', {}, what)]));
  initMarkers();
  initJournal();
  initUpdates();
  renderTeach();
  prefs = { ...prefs, ...(await window.overlay.getPrefs()) };
  await loadDb();
  await loadProgress();
  renderMapsStatus();
})();
