import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuestMarkers, markersFor, buildContainerSpots, buildItemSpots, pinnedFor, pinSpots, pinLines, dropSources, worthLooting } from '../src/questMarkers.js';

const files = {
  quests: {
    pack_version: 'b1',
    maps: [{ key: 'Map02', id: 2, slug: 'jacques-bridge', name: 'Jacques Bridge', w: 4096, h: 4096, image: '/media/maps/jacques-bridge.webp?v=1' }],
    quests: {
      'Quest.Reynauld.Q02': { slug: 'bearing-arms', title: 'Bearing Arms', giver: 'reynauld', kind: 'story', maps: ['Map02'], objectives: [{ okey: 'bearing-arms|ID_Ammo', label: 'Find Heavy Ammunition', type: 'collect', count: 10 }] },
      'Quest.Piro.Q01': { slug: 'remains', title: 'Remains', giver: 'piro', kind: 'story', maps: ['Map02'], objectives: [] },
    },
  },
  geo: {
    Map02: {
      obj: {
        'bearing-arms|ID_Ammo': [
          [100, 100, 1, 99, 1, 1, 'h', 0, null], // crate 9.9 %
          [2000, 2000, 3, 161, 2, 2, 'h', 0, null], // placed 16.1 %
          [2050, 2050, 3, 161, 2, 3, 'h', 0, null], // close to the one above
          [2050, 2050, 3, 161, 2, 3, 'h', 0, null], // duplicate
        ],
      },
      pl: { 'Quest.Piro.Q01': [[500, 600, 0, null, 'h']], 'Quest.Unknown': [[1, 1, 0, null, 'h']] },
    },
  },
  str: { Map02: { s: ['Convoy', 'Munitions Crate', 'Heavy Ammunition'] } },
};

test('builds maps, quests and markers per map', () => {
  const d = buildQuestMarkers(files);
  assert.equal(d.build, 'b1');
  assert.equal(d.maps[0].image, '/media/maps/jacques-bridge.webp');
  assert.deepEqual(d.quests['bearing-arms'].maps, ['jacques-bridge']);
  const ba = d.markers['jacques-bridge']['bearing-arms'];
  assert.equal(ba.length, 3, 'duplicates dropped');
  assert.deepEqual(ba[0], { okey: 'bearing-arms|ID_Ammo', x: 100, y: 100, how: 'container', chance: 0.099, source: 'Munitions Crate' });
  assert.deepEqual(d.markers['jacques-bridge'].remains, [{ okey: null, x: 500, y: 600, how: 'place', chance: null, source: 'Convoy' }]);
});

test('filters low chances and merges nearby spots', () => {
  const d = buildQuestMarkers(files);
  const m = markersFor(d, 'jacques-bridge', [{ slug: 'bearing-arms', n: 3 }, { slug: 'remains', n: 1 }]);
  assert.equal(m.length, 2);
  assert.equal(m[0].spots.length, 2);
  assert.equal(m[0].x, 2025);
  assert.equal(m[0].n, 3);
  assert.equal(m[1].how, 'place');
  assert.equal(markersFor(d, 'jacques-bridge', [{ slug: 'bearing-arms', n: 1 }], { minChance: 0 }).length, 2);
  assert.deepEqual(markersFor(d, 'nowhere', [{ slug: 'bearing-arms', n: 1 }]), []);
});

test('container spots come from the points files, of any point type', () => {
  const maps = [{ id: 2, slug: 'jacques-bridge' }, { id: 1, slug: 'sarlat-farm' }];
  const points = {
    2: {
      containers: {
        'Blacksmith Chest': { label: 'Tooling Bin', ns: 'tooling-bin', img: '/media/containers/tooling-bin.webp?v=1' },
        'LI Bookshelf Single': { label: 'Wardrobe', ns: 'wardrobe', img: '/media/containers/wardrobe.webp?v=2' },
        'LI Bookshelf Double': { label: 'Wardrobe', ns: 'wardrobe', img: '/media/containers/wardrobe.webp?v=2' },
      },
      points: [
        { x: 10.4, y: 20.6, point_type: 'container', container_type: 'Blacksmith Chest' },
        { x: 30, y: 40, point_type: 'loot', container_type: 'LI Bookshelf Single' },
        { x: 50, y: 60, point_type: 'loot', container_type: 'LI Bookshelf Double' },
        { x: 1, y: 1, point_type: 'container', container_type: "Extractor's Cache" }, // not in the table
        { x: 2, y: 2, point_type: 'ai-spawn', container_type: 'Mobs_Rare' },
      ],
    },
  };
  const c = buildContainerSpots(points, maps);
  assert.deepEqual(Object.keys(c).sort(), ['tooling-bin', 'wardrobe']);
  assert.deepEqual(c['tooling-bin'], { label: 'Tooling Bin', img: '/media/containers/tooling-bin.webp', spots: { 'jacques-bridge': [{ x: 10, y: 21 }] } });
  assert.equal(c.wardrobe.spots['jacques-bridge'].length, 2, 'internal types with the same page merge');

  const data = { containers: c, items: {} };
  const tb = pinnedFor(data, 'jacques-bridge', ['tooling-bin']);
  assert.equal(tb.length, 1);
  assert.deepEqual({ ...tb[0], spots: undefined }, { pin: 'tooling-bin', kind: 'box', label: 'Tooling Bin', img: '/media/containers/tooling-bin.webp', x: 10, y: 21, spots: undefined });
  assert.equal(pinnedFor(data, 'jacques-bridge', ['wardrobe']).length, 2, 'container spots are never merged');
  assert.deepEqual(pinnedFor(data, 'sarlat-farm', ['tooling-bin']), []);
  assert.deepEqual(pinnedFor(data, 'jacques-bridge', ['unknown', 'item:unknown']), []);
  assert.deepEqual(buildContainerSpots(undefined, maps), {});
});

test('item spots: gathering, loose pools, keys and container drops', () => {
  const maps = [{ id: 2, slug: 'jacques-bridge' }];
  const points = {
    2: {
      containers: { 'Blacksmith Chest': { label: 'Tooling Bin', ns: 'tooling-bin', img: '/media/containers/tooling-bin.webp' } },
      loosePool: { LIT_Loose_Ammo: [{ slug: 'copper-coin', prob: 0.8 }, { slug: 'heavy-ammunition', prob: 0.05 }] },
      points: [
        { x: 100, y: 100, point_type: 'harvest', item_slug: 'copper-twine' },
        { x: 120, y: 100, point_type: 'harvest', item_slug: 'copper-twine' }, // merges with the one above
        { x: 500, y: 500, point_type: 'loose', loot_table: 'LIT_Loose_Ammo' },
        { x: 600, y: 600, point_type: 'loose', loot_table: 'LIT_Nope', item_slug: 'bavarian-standard' },
        { x: 700, y: 700, point_type: 'key', item_slug: 'bloodrooms-key' },
        { x: 110, y: 110, point_type: 'container', container_type: 'Blacksmith Chest' },
        { x: 900, y: 900, point_type: 'container', container_type: 'Blacksmith Chest' },
      ],
    },
  };
  const db = {
    sections: {
      items: [
        { section: 'items', id: 'saltpetre', title: 'Saltpetre', image: '/media/items/S.png?v=1', tabs: { Obtain: { 'By chance · Containers': [{ name: 'Tooling Bin', href: '/containers/tooling-bin', odds: { pct: 18.71 } }, { name: 'Rare', href: '/containers/rare', odds: { pct: 2 } }] } } },
        { section: 'items', id: 'copper-twine', title: 'Copper Twine', image: '/media/items/C.png', tabs: { Obtain: { 'From vendors': [{ name: 'X', href: '/npcs/x' }] } } },
        { section: 'items', id: 'nowhere', title: 'Nowhere', tabs: {} },
      ],
      gathering: [{ section: 'gathering', id: 'copper-twine', title: 'Copper Twine', image: '/media/items/C.png' }],
    },
  };
  const items = buildItemSpots(points, maps, db);
  assert.equal(items.nowhere, undefined, 'items with no map presence are left out');
  assert.deepEqual(items.saltpetre.drops, [{ ns: 'tooling-bin', chance: 0.1871 }, { ns: 'rare', chance: 0.02 }]);
  assert.equal(items.saltpetre.img, '/media/items/S.png');
  assert.deepEqual(items['copper-coin'].spots['jacques-bridge'], [{ x: 500, y: 500, how: 'loose', chance: 0.8 }]);
  assert.deepEqual(items['bavarian-standard'].spots['jacques-bridge'], [{ x: 600, y: 600, how: 'loose', chance: null }]);
  assert.equal(items['bloodrooms-key'].spots['jacques-bridge'][0].how, 'key');

  const data = { containers: buildContainerSpots(points, maps), items };
  // An item that only drops from containers has no spots of its own; its containers are sources.
  assert.deepEqual(pinSpots(data, 'jacques-bridge', 'item:saltpetre'), []);
  assert.deepEqual(pinnedFor(data, 'jacques-bridge', ['item:saltpetre']), []);
  assert.deepEqual(dropSources(data, 'jacques-bridge', 'saltpetre').map((d) => [d.ns, d.chance, d.spots]), [['tooling-bin', 0.1871, 2]], 'the 2 % container is left out');
  assert.equal(dropSources(data, 'jacques-bridge', 'saltpetre', { minChance: 0.2 }).length, 0);
  assert.deepEqual(dropSources(data, 'sarlat-farm', 'saltpetre'), []);
  assert.equal(pinSpots(data, 'jacques-bridge', 'item:heavy-ammunition').length, 0, '5 % loose share is under 10 %');
  assert.equal(pinSpots(data, 'jacques-bridge', 'item:heavy-ammunition', { minChance: 0 }).length, 1);

  const twine = pinnedFor(data, 'jacques-bridge', ['item:copper-twine']);
  assert.equal(twine.length, 1);
  assert.equal(twine[0].spots.length, 2);
  assert.equal(twine[0].x, 110);
  assert.deepEqual(pinLines(twine[0]), ['gathering node']);

  const loot = worthLooting(data, 'jacques-bridge', ['saltpetre', 'copper-twine', 'heavy-ammunition', 'nowhere']);
  assert.deepEqual(loot.here.map((x) => [x.slug, x.spots]), [['copper-twine', 2]], 'loose 5 % and unknown items are left out');
  assert.deepEqual(loot.boxes.map((b) => [b.ns, b.items, b.spots]), [['tooling-bin', ['Saltpetre'], 2]], 'the 2 % container is left out');
  assert.deepEqual(worthLooting(data, 'sarlat-farm', ['saltpetre', 'copper-twine']), { here: [], boxes: [] });
  assert.equal(worthLooting(data, 'jacques-bridge', ['heavy-ammunition'], { minChance: 0 }).here.length, 1);
});
