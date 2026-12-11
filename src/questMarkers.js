// Quest markers from the Quest Tracker files captured in data/maps/raw (see src/mapCapture.js).
//
// quests.en.json: maps (key, id, slug, size, image) and every quest with its objectives.
// geo.<Map>.json:
//   obj["<quest-slug>|<target>"] = [[x, y, how, chance‰, label, pointId, hash, z, extra], …]
//     every spot where that objective can be done: a container that can drop the item,
//     a placed item, a gathering node or an objective location. x/y are map-image pixels.
//     how: 0 objective, 1 container, 2 gathering, 3 placed item. chance is in tenths of a
//     percent (99 = 9.9 %), null when it always counts.
//   pl["Quest.Giver.Id"] = [[x, y, label, _, hash], …]   places a quest sends you to.
// str.<Map>.en.json: s[label] is the display name for those label indexes.
// Pure (no Node APIs): the overlay page imports markersFor too. Loading is in questMarkersLoad.js.

const HOW = ['objective', 'container', 'gather', 'placed'];

// files: { quests, geo: { [mapKey]: geo }, str: { [mapKey]: str } } (parsed JSON).
export function buildQuestMarkers(files) {
  const q = files.quests;
  const maps = q.maps.map((m) => ({ key: m.key, id: m.id, slug: m.slug, name: m.name, w: m.w, h: m.h, image: m.image?.replace(/\?.*$/, '') ?? null }));
  const quests = {};
  const slugById = {};
  for (const [id, x] of Object.entries(q.quests)) {
    slugById[id] = x.slug;
    quests[x.slug] = {
      id,
      title: x.title,
      giver: x.giver,
      kind: x.kind,
      maps: (x.maps ?? []).map((k) => maps.find((m) => m.key === k)?.slug).filter(Boolean),
      objectives: (x.objectives ?? []).map((o) => ({ okey: o.okey, label: o.label, type: o.type, count: o.count, optional: Boolean(o.optional) })),
    };
  }

  const markers = {};
  for (const m of maps) {
    const geo = files.geo?.[m.key];
    if (!geo) continue;
    const names = files.str?.[m.key]?.s ?? geo.s ?? [];
    const byQuest = (markers[m.slug] = {});
    const seen = new Set();
    const add = (questSlug, mk) => {
      const k = `${questSlug}|${mk.okey}|${mk.x}|${mk.y}`;
      if (seen.has(k)) return;
      seen.add(k);
      (byQuest[questSlug] ??= []).push(mk);
    };
    for (const [okey, spots] of Object.entries(geo.obj ?? {})) {
      const questSlug = okey.split('|')[0];
      for (const t of spots) {
        add(questSlug, {
          okey,
          x: t[0],
          y: t[1],
          how: HOW[t[2]] ?? 'objective',
          chance: typeof t[3] === 'number' && t[2] !== 0 ? t[3] / 1000 : null,
          source: names[t[4]] ?? null,
        });
      }
    }
    for (const [questId, spots] of Object.entries(geo.pl ?? {})) {
      const questSlug = slugById[questId];
      if (!questSlug) continue;
      for (const t of spots) add(questSlug, { okey: null, x: t[0], y: t[1], how: 'place', chance: null, source: names[t[2]] ?? null });
    }
  }
  return { build: q.pack_version ?? null, maps, quests, markers, containers: buildContainerSpots(files.points, maps), items: buildItemSpots(files.points, maps, files.db) };
}

// Every spot of every container type, from the points files (points/<map id>.json).
// points.containers maps the game's internal type ("Blacksmith Chest") to the site's
// container page: ns is its slug (/containers/tooling-bin, the db record id), label its name.
// Spots are points of any point_type ('container' or 'loot') whose container_type is in
// that table; x/y are the same map-image pixels as the quest markers.
// points: { [mapId]: points json } -> { [ns]: { label, img, spots: { [mapSlug]: [{ x, y }] } } }
export function buildContainerSpots(points, maps) {
  const out = {};
  for (const m of maps) {
    const p = points?.[m.id];
    if (!p?.points || !p.containers) continue;
    for (const pt of p.points) {
      const c = p.containers[pt.container_type];
      if (!c?.ns) continue;
      const e = (out[c.ns] ??= { label: c.label, img: c.img?.replace(/\?.*$/, '') ?? null, spots: {} });
      (e.spots[m.slug] ??= []).push({ x: Math.round(pt.x), y: Math.round(pt.y) });
    }
  }
  return out;
}

// Where each item can be found, for item Map Pins. Keys are item slugs (/items/<slug>; the
// gathering pages share them).
// - spots: from the points files, exact places: 'gather' (harvest nodes), 'loose' (loose
//   pickups, chance = this item's share of the spot's loot pool; null when it is the spot's
//   own item and not in a pool), 'key' (key spots).
// - drops: containers that can hold it (the item page's "By chance · Containers" list), with
//   the chance per opening; their spots come from buildContainerSpots().
// db: data/db.json (label and picture of each item, and its drops). Either input may be missing.
// -> { [slug]: { label, img, spots: { [mapSlug]: [{ x, y, how, chance }] }, drops: [{ ns, chance }] } }
export function buildItemSpots(points, maps, db) {
  const out = {};
  const entry = (slug) => (out[slug] ??= { label: slug, img: null, spots: {}, drops: [] });
  for (const r of [...(db?.sections?.gathering ?? []), ...(db?.sections?.items ?? [])]) {
    const e = entry(r.id);
    e.label = r.title;
    e.img = r.image?.replace(/\?.*$/, '') ?? e.img;
    if (r.section !== 'items') continue;
    for (const [k, list] of Object.entries(r.tabs?.Obtain ?? {})) {
      if (!/Containers/.test(k)) continue;
      for (const c of list) {
        const ns = c.href?.match(/^\/containers\/([^/?#]+)/)?.[1];
        const pct = c.odds?.pct;
        if (ns && typeof pct === 'number') e.drops.push({ ns, chance: Math.round(pct * 100) / 10000 });
      }
    }
  }
  for (const m of maps) {
    const p = points?.[m.id];
    if (!p?.points) continue;
    const add = (slug, pt, how, chance) => {
      if (!slug) return;
      (entry(slug).spots[m.slug] ??= []).push({ x: Math.round(pt.x), y: Math.round(pt.y), how, chance });
    };
    for (const pt of p.points) {
      if (pt.point_type === 'harvest') add(pt.item_slug, pt, 'gather', null);
      else if (pt.point_type === 'key') add(pt.item_slug, pt, 'key', null);
      else if (pt.point_type === 'loose') {
        const pool = p.loosePool?.[pt.loot_table] ?? [];
        for (const it of pool) add(it.slug, pt, 'loose', typeof it.prob === 'number' ? it.prob : null);
        if (pt.item_slug && !pool.some((it) => it.slug === pt.item_slug)) add(pt.item_slug, pt, 'loose', null);
      }
    }
  }
  // Only items that can be put on a map.
  for (const [slug, e] of Object.entries(out)) if (!e.drops.length && !Object.keys(e.spots).length) delete out[slug];
  return out;
}

// A Map Pin is a container slug ('tooling-bin') or 'item:<item slug>'.
export const itemPin = (slug) => `item:${slug}`;
export function pinInfo(data, pin) {
  if (pin.startsWith('item:')) {
    const e = data?.items?.[pin.slice(5)];
    return e ? { kind: 'item', label: e.label, img: e.img } : null;
  }
  const c = data?.containers?.[pin];
  return c ? { kind: 'box', label: c.label, img: c.img } : null;
}

// Every spot of one pin on one map, before merging: [{ x, y, how, chance, source }].
// how: 'box' for a pinned container's own spots; for items 'gather' | 'loose' | 'key', the places
// it is for sure. Containers it may drop from are not spots (one container type can stand in
// hundreds of places on a map); see dropSources().
export function pinSpots(data, mapSlug, pin, { minChance = 0.1 } = {}) {
  if (!pin.startsWith('item:')) return (data?.containers?.[pin]?.spots[mapSlug] ?? []).map((s) => ({ x: s.x, y: s.y, how: 'box', chance: null, source: null }));
  const e = data?.items?.[pin.slice(5)];
  return (e?.spots[mapSlug] ?? []).filter((s) => s.chance === null || s.chance >= minChance).map((s) => ({ ...s, source: null }));
}

// Container types on one map an item may drop from, best chance first:
// [{ ns, label, img, chance, spots }] (spots: how many stand on this map).
export function dropSources(data, mapSlug, slug, { minChance = 0.1 } = {}) {
  return (data?.items?.[slug]?.drops ?? [])
    .filter((d) => d.chance >= minChance && data.containers?.[d.ns]?.spots[mapSlug]?.length)
    .map((d) => { const c = data.containers[d.ns]; return { ns: d.ns, label: c.label, img: c.img, chance: d.chance, spots: c.spots[mapSlug].length }; })
    .sort((a, b) => b.chance - a.chance);
}

// What to loot on one map for the items you still need (item slugs): the items lying in fixed
// places there, and container types ranked by how many of those items they may hold.
// -> { here: [{ slug, label, img, spots }], boxes: [{ ns, label, img, items: [label], spots }] }
export function worthLooting(data, mapSlug, slugs, { minChance = 0.1 } = {}) {
  const ok = (c) => c === null || c >= minChance;
  const here = [];
  const boxes = new Map();
  for (const slug of slugs) {
    const e = data?.items?.[slug];
    if (!e) continue;
    const fixed = (e.spots[mapSlug] ?? []).filter((s) => ok(s.chance));
    if (fixed.length) here.push({ slug, label: e.label, img: e.img, spots: fixed.length });
    for (const d of e.drops) {
      const c = data.containers?.[d.ns];
      const n = c?.spots[mapSlug]?.length;
      if (!n || !ok(d.chance)) continue;
      const b = boxes.get(d.ns) ?? { ns: d.ns, label: c.label, img: c.img, items: [], spots: n };
      if (!b.items.includes(e.label)) b.items.push(e.label);
      boxes.set(d.ns, b);
    }
  }
  return { here, boxes: [...boxes.values()].sort((a, b) => b.items.length - a.items.length || b.spots - a.spots) };
}

// Markers for the Map Pins on one map: [{ pin, kind, label, img, x, y, spots }].
// A container's spots are drawn one by one; an item's are merged when closer than `radius` map pixels.
export function pinnedFor(data, mapSlug, pins = [], { minChance = 0.1, radius = 60 } = {}) {
  const out = [];
  for (const pin of pins) {
    const info = pinInfo(data, pin);
    if (!info) continue;
    const spots = pinSpots(data, mapSlug, pin, { minChance });
    if (info.kind === 'box') {
      for (const s of spots) out.push({ pin, ...info, x: s.x, y: s.y, spots: [s] });
      continue;
    }
    const groups = [];
    for (const s of spots) {
      const g = groups.find((c) => Math.hypot(c.x - s.x, c.y - s.y) <= radius);
      if (g) {
        g.spots.push(s);
        g.x = g.spots.reduce((a, p) => a + p.x, 0) / g.spots.length;
        g.y = g.spots.reduce((a, p) => a + p.y, 0) / g.spots.length;
      } else groups.push({ pin, ...info, x: s.x, y: s.y, spots: [s] });
    }
    out.push(...groups);
  }
  return out;
}

// Hover text for a pinned marker: what can be found there and how likely.
export function pinLines(g) {
  const pct = (c) => `${(c * 100).toFixed(c < 0.1 ? 1 : 0)} %`;
  const HOW = { gather: 'gathering node', loose: 'loose pickup', key: 'key spot' };
  return [...new Set(g.spots.map((s) => `${s.source ?? HOW[s.how] ?? ''}${s.chance != null ? ` (${pct(s.chance)})` : ''}`))].filter(Boolean);
}

// Markers worth drawing for some quests on one map: drops below minChance are left out
// (like the site's "Chance ≥ 10 %"), and spots closer than `radius` map pixels are merged
// into one marker with a count. quests: [{ slug, n }] where n is the number shown on it.
export function markersFor(data, mapSlug, quests, { minChance = 0.1, radius = 120 } = {}) {
  const out = [];
  for (const { slug, n } of quests) {
    const spots = (data?.markers?.[mapSlug]?.[slug] ?? []).filter((m) => m.chance === null || m.chance >= minChance);
    const groups = [];
    for (const s of spots) {
      const g = groups.find((c) => c.how === s.how && Math.hypot(c.x - s.x, c.y - s.y) <= radius);
      if (g) {
        g.spots.push(s);
        g.x = g.spots.reduce((a, p) => a + p.x, 0) / g.spots.length;
        g.y = g.spots.reduce((a, p) => a + p.y, 0) / g.spots.length;
      } else groups.push({ quest: slug, n, how: s.how, x: s.x, y: s.y, spots: [s] });
    }
    out.push(...groups);
  }
  return out;
}

// The quests that get markers, numbered like the site's tracker: your pins first, then the
// quests you track on the site, without duplicates, finished or unknown ones.
// Used by the Map tab and by the markers over the in-game map, so both number alike.
export function activeQuests(data, { pinned = [], tracked = [], done = [] } = {}) {
  const d = new Set(done);
  return [...new Set([...pinned, ...tracked])].filter((s) => data?.quests?.[s] && !d.has(s)).map((slug, i) => ({ slug, n: i + 1 }));
}
