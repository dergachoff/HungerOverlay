// Map tab: the site's map picture with markers for your pinned/tracked quests, numbered and
// coloured like the site's Quest Tracker, plus the Map Pins: every spot of a pinned container,
// or where a pinned item can be found (its icon; possible drops honour the chance filter). Data comes from src/questMarkers.js (main process).
// Wheel zooms around the cursor, drag pans.
import { markersFor, activeQuests, pinnedFor, pinInfo, pinLines, dropSources, worthLooting, itemPin } from '../questMarkers.js';

// Same palette the site uses for tracked quests.
export const PALETTE = ['#e9745e', '#5ec5e9', '#7ed957', '#c77dff', '#ff9f43', '#4ecca3', '#f4c542', '#f06292', '#a1887f', '#26c6da'];
const CHANCES = [0, 0.05, 0.1, 0.25];

let view = { map: null, minChance: 0.1, zoom: 1, x: 0, y: 0 };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), sv);
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== '').map((k) => (k instanceof Node ? k : String(k))));
  return el;
}

const pct = (c) => `${(c * 100).toFixed(c < 0.1 ? 1 : 0)} %`;

// box: container element. data: buildQuestMarkers() output or null.
// pinned: quest slugs in display order; done: Set of finished quest slugs.
// mapPins: Map Pins (container slugs or 'item:<slug>'); onUnpin(pin): the legend's × was clicked;
// onPin(pin): a Show button was clicked (toggles that pin); needed: item slugs your quests still need.
// minChance: the saved drop filter; onChance(c): it was changed here (the caller saves and redraws).
const img = (p) => `hoimg://local/?p=${encodeURIComponent(p)}`;
export function renderQuestMap(box, opts) {
  const { data, pinned, done, mapPins = [], onUnpin = null, onPin = null, needed = [], hidden = [], onHide = null } = opts;
  // Pins removed while the Map is open keep their row (dimmed, with Undo) until the tab or map
  // changes, so the list under the cursor doesn't shrink and scroll away.
  if (opts.fresh) view.seen = [];
  view.seen = [...new Set([...(view.seen ?? []), ...mapPins])];
  if (typeof opts.minChance === 'number') view.minChance = opts.minChance;
  if (!data) {
    box.replaceChildren(h('p', { class: 'muted' }, 'No quest markers yet. In My progress, open the import window and visit each map in the site\'s Quest Tracker.'));
    return;
  }
  const numbered = activeQuests(data, { pinned, done: [...done] });
  const boxes = (slug) => pinnedFor(data, slug, mapPins, { minChance: view.minChance }).length;
  const withMarkers = data.maps.filter((m) => count(m) || boxes(m.slug));
  if (!view.map || !data.maps.some((m) => m.slug === view.map)) {
    view.map = [...withMarkers].sort((a, b) => count(b) - count(a) || boxes(b.slug) - boxes(a.slug))[0]?.slug ?? data.maps[0]?.slug;
  }
  function count(m) {
    return numbered.filter((q) => data.markers[m.slug]?.[q.slug]?.length).length;
  }
  const map = data.maps.find((m) => m.slug === view.map);

  const select = h('select', { onchange: (e) => { view = { ...view, map: e.target.value, zoom: 1, x: 0, y: 0, seen: [] }; renderQuestMap(box, opts); } },
    ...data.maps.map((m) => h('option', { value: m.slug, selected: m.slug === view.map ? '' : null }, `${m.name}${count(m) ? ` · ${count(m)}` : ''}${boxes(m.slug) ? ` · 📍${boxes(m.slug)}` : ''}`)));
  const chance = h('select', { title: 'Hide drops below this chance, here and on the in-game map', onchange: (e) => {
    view.minChance = Number(e.target.value);
    if (opts.onChance) opts.onChance(view.minChance);
    else renderQuestMap(box, opts);
  } },
    ...CHANCES.map((c) => h('option', { value: c, selected: c === view.minChance ? '' : null }, c ? `Chance ≥ ${pct(c)}` : 'Any chance')));

  const legend = h('ol', { class: 'qm-legend' }, ...numbered.map(({ slug, n }) => {
    const here = data.markers[view.map]?.[slug]?.length;
    const spots = (data.markers[view.map]?.[slug] ?? []).filter((m) => m.chance === null || m.chance >= view.minChance).length;
    const off = hidden.includes(slug);
    return h('li', { class: [here ? null : 'qm-away', off ? 'qm-off' : null, onHide ? 'qm-toggle' : null].filter(Boolean).join(' ') || null,
      title: onHide ? (off ? 'Hidden on the maps · click to show' : 'Click to hide its markers on the maps') : null,
      onclick: onHide ? () => onHide(slug) : null },
      h('span', { class: 'qm-dot', style: { background: PALETTE[(n - 1) % PALETTE.length] } }, n),
      data.quests[slug].title,
      off ? h('span', { class: 'muted' }, ' · hidden') : null,
      here && !off ? h('span', { class: 'muted' }, ` · ${spots} spot${spots === 1 ? '' : 's'}`) : null,
      here || off ? null : h('span', { class: 'muted' }, data.quests[slug].maps.length ? ` · ${data.quests[slug].maps.join(', ').replace(/-/g, ' ')}` : ' · no map spots'));
  }));

  const pinMarks = pinnedFor(data, view.map, mapPins, { minChance: view.minChance });
  const boxLegend = view.seen.map((pin) => [pin, pinInfo(data, pin)]).filter(([, c]) => c).map(([pin, c]) => {
    const gone = !mapPins.includes(pin);
    const here = pinMarks.filter((g) => g.pin === pin).reduce((a, g) => a + g.spots.length, 0);
    // An item's possible containers are listed, not drawn: one type can stand in hundreds of places.
    const drops = c.kind === 'item' ? dropSources(data, view.map, pin.slice(5), { minChance: view.minChance }) : [];
    const note = [here && `${here} here`, drops.length && 'may drop from:'].filter(Boolean).join(' · ') || (c.kind === 'item' ? 'none here at this chance' : 'none on this map');
    return h('li', { class: ['qm-pinrow', here || drops.length ? null : 'qm-away', gone ? 'qm-removed' : null].filter(Boolean).join(' ') },
      h('div', { class: 'qm-pinhead' },
        c.img ? h('span', { class: `qm-boxico ${c.kind === 'item' ? 'qm-itemico' : ''}` }, h('img', { src: img(c.img), alt: '' })) : h('span', { class: 'qm-dot qm-box' }),
        c.label,
        h('span', { class: 'muted' }, gone ? ' · removed' : ` · ${note}`),
        gone ? (onPin ? h('button', { class: 'map-pin', onclick: () => onPin(pin) }, 'Undo') : null)
          : onUnpin ? h('button', { class: 'pin', title: 'Remove the Map Pin', onclick: () => onUnpin(pin) }, '×') : null),
      drops.length && onPin ? h('ul', { class: 'qm-drops' }, ...drops.slice(0, 3).map((d) => h('li', {},
        d.img ? h('span', { class: 'qm-boxico' }, h('img', { src: img(d.img), alt: '' })) : h('span', { class: 'qm-dot qm-box' }),
        d.label,
        h('span', { class: 'muted' }, ` · ${pct(d.chance)} · ${d.spots} here`),
        h('button', { class: `map-pin${mapPins.includes(d.ns) ? ' on' : ''}`, title: 'Show this container on the maps', onclick: () => onPin(d.ns) }, mapPins.includes(d.ns) ? '📍 Shown' : '📍 Show')))) : null);
  });

  const stage = h('div', { class: 'qm-stage' });
  const layer = h('div', { class: 'qm-layer' });
  if (map?.image) layer.append(h('img', { class: 'qm-img', src: `hoimg://local/?p=${encodeURIComponent(map.image)}`, alt: '', draggable: 'false', onerror: (e) => { e.target.replaceWith(h('div', { class: 'qm-noimg muted' }, 'Map picture missing from data/images/')); } }));
  // Map Pins under the quest markers: an item where it is for sure (gathering, loose, key), or a container.
  for (const g of pinMarks) {
    const cls = g.kind === 'box' ? 'qm-box-mk' : 'qm-item-mk';
    const lines = g.kind === 'item' ? pinLines(g) : [];
    const title = `${g.label}${g.spots.length > 1 ? `\n${g.spots.length} spots` : ''}${lines.length ? `\n${lines.join(', ')}` : ''}`;
    layer.append(h('div', { class: cls, 'data-tip': title, style: { left: `${(g.x / map.w) * 100}%`, top: `${(g.y / map.h) * 100}%` } },
      g.img ? h('img', { src: img(g.img), alt: '', draggable: 'false' }) : null,
      g.spots.length > 1 ? h('i', {}, g.spots.length) : null));
  }
  for (const g of markersFor(data, view.map, numbered.filter((q) => !hidden.includes(q.slug)), { minChance: view.minChance })) {
    const q = data.quests[g.quest];
    const label = (o) => q.objectives.find((x) => x.okey === o)?.label;
    const lines = [...new Set(g.spots.map((s) => `${s.source ?? s.how}${s.chance != null ? ` (${pct(s.chance)})` : ''}`))];
    const title = `${g.n}. ${q.title}\n${label(g.spots[0].okey) ?? ''}\n${g.spots.length > 1 ? `${g.spots.length} spots: ` : ''}${lines.slice(0, 4).join(', ')}${lines.length > 4 ? ', …' : ''}`.replace(/\n\n/, '\n');
    layer.append(h('div', {
      class: `qm-mk ${g.how === 'placed' ? 'qm-dia' : ''}`,
      'data-tip': title,
      style: { left: `${(g.x / map.w) * 100}%`, top: `${(g.y / map.h) * 100}%`, '--c': PALETTE[(g.n - 1) % PALETTE.length] },
    }, h('b', {}, g.n), g.spots.length > 1 ? h('i', {}, g.spots.length) : null));
  }
  stage.append(layer);
  // Hover a marker: its quest step or pin, drawn in the stage (the native title tooltip is slow and plain).
  const tip = h('div', { class: 'qm-tip', hidden: '' });
  stage.append(tip);
  layer.addEventListener('pointerover', (e) => {
    const mk = e.target.closest('[data-tip]');
    if (!mk || e.buttons) return;
    const [head, ...rest] = mk.dataset.tip.split('\n');
    tip.replaceChildren(h('b', {}, head), ...rest.filter(Boolean).map((l) => h('div', {}, l)));
    tip.hidden = false;
    const sr = stage.getBoundingClientRect(), mr = mk.getBoundingClientRect();
    const x = Math.min(Math.max(mr.left + mr.width / 2 - sr.left - tip.offsetWidth / 2, 4), sr.width - tip.offsetWidth - 4);
    const above = mr.top - sr.top - tip.offsetHeight - 6;
    tip.style.left = `${x}px`;
    tip.style.top = `${above >= 4 ? above : mr.bottom - sr.top + 6}px`;
  });
  layer.addEventListener('pointerout', (e) => { if (!e.relatedTarget?.closest?.('[data-tip]')) tip.hidden = true; });

  const apply = () => {
    layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    layer.style.setProperty('--z', view.zoom);
  };
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const z = Math.min(8, Math.max(1, view.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
    view.x = px - ((px - view.x) * z) / view.zoom;
    view.y = py - ((py - view.y) * z) / view.zoom;
    view.zoom = z;
    if (z === 1) view.x = view.y = 0;
    apply();
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    tip.hidden = true;
    const sx = e.clientX - view.x, sy = e.clientY - view.y;
    stage.setPointerCapture(e.pointerId);
    const move = (ev) => { view.x = ev.clientX - sx; view.y = ev.clientY - sy; apply(); };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', () => stage.removeEventListener('pointermove', move), { once: true });
  });
  apply();

  box.replaceChildren(...[
    h('div', { class: 'qm-tools' }, select, chance),
    stage,
    numbered.length ? [h('h3', { class: 'qm-h' }, 'Your quests', onHide ? h('small', {}, ' · click one to hide or show') : null), legend] : h('p', { class: 'muted' }, 'Pin or track quests (My progress) to see them here.'),
    boxLegend.length ? h('ul', { class: 'qm-legend' }, ...boxLegend) : h('p', { class: 'muted' }, 'Open a container or item in Search and use 📍 Map Pin to show where it is here.'),
    lootSection(),
  ].flat().filter(Boolean));

  // Where to get the items your quests still need on this map: items lying there for sure, then
  // container types ranked by how many of them they may hold. Show pins one on both maps.
  function lootSection() {
    if (!needed.length || !onPin) return null;
    const { here, boxes: kinds } = worthLooting(data, view.map, needed, { minChance: view.minChance });
    const rows = [
      ...here.map((x) => ({ pin: itemPin(x.slug), img: x.img, item: true, label: x.label, note: `${x.spots} here for sure` })),
      ...kinds.map((b) => ({ pin: b.ns, img: b.img, label: b.label, note: `may hold ${b.items.length} you need`, title: b.items.join(', ') })),
    ];
    if (!rows.length) return null;
    return [
      h('h3', { class: 'qm-h' }, 'Worth looting here'),
      h('ul', { class: 'qm-drops qm-loot' }, ...(view.allLoot ? rows : rows.slice(0, 5)).map((r) => h('li', { title: r.title ?? null },
        r.img ? h('span', { class: `qm-boxico ${r.item ? 'qm-itemico' : ''}` }, h('img', { src: img(r.img), alt: '' })) : h('span', { class: 'qm-dot qm-box' }),
        r.label,
        h('span', { class: 'muted' }, ` · ${r.note}`),
        h('button', { class: `map-pin${mapPins.includes(r.pin) ? ' on' : ''}`, title: 'Show it on the maps', onclick: () => onPin(r.pin) }, mapPins.includes(r.pin) ? '📍 Shown' : '📍 Show')))),
      rows.length > 5 ? h('button', { class: 'more', onclick: () => { view.allLoot = !view.allLoot; renderQuestMap(box, opts); } }, view.allLoot ? 'Show fewer' : `Show all ${rows.length}`) : null,
    ];
  }
}
