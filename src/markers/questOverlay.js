// Main-process side of the quest markers on the in-game map.
//
// - Gives the capture window grey 2048² copies of the map pictures (data/images) to find
//   the map with (mapScan.js / src/vision/mapTrack.js).
// - Gets back where the map sits in the game's frame, and draws the markers of your
//   pinned/tracked quests there, numbered as in the Map tab, and the spots of the containers
//   and items given a Map Pin, in the shared click-through
//   layer over the game (layer.js, drawn by questLayer.js). They show only while the map is open.
// Runs only while the in-game markers are on (Settings), because it rides on their capture.
import { ipcMain, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { imageFile } from '../imagePath.js';
import { loadQuestMarkers } from '../questMarkersLoad.js';
import { markersFor, activeQuests, pinnedFor, pinLines } from '../questMarkers.js';
import { gameDisplay } from './layer.js';
import { decodeProgress } from '../progress.js';
import { DEFAULT_SIDE } from '../vision/mapLocate.js';

const SIDE = 2048;

// getSettings(): overlay settings ({ character, pinned, mapPins, minChance }); dataDir: data/; layer: layer.js.
// getProgress(): progress as the rest of the overlay sees it (site import, Journal syncs and the
// game's own pins merged); defaults to the site import alone.
export function createQuestOverlay({ dataDir, getSettings, layer, getProgress = null }) {
  let data = null; // loadQuestMarkers()
  let view = null; // last result from the capture window
  let marks = []; // markers for view.slug, in site px

  async function load() {
    data = await loadQuestMarkers(path.join(dataDir, 'maps', 'raw')).catch(() => null);
  }

  // Which quests, in the Map tab's order. The character is the one picked in My progress,
  // or the one with most quests done (the overlay's default) when none is picked yet.
  async function active() {
    const progress = getProgress
      ? await getProgress()
      : decodeProgress(JSON.parse(await fs.readFile(path.join(dataDir, 'progress.json'), 'utf8').catch(() => 'null')));
    const chars = progress?.characters ?? {};
    const s = getSettings();
    const name = s.character && chars[s.character] ? s.character : Object.keys(chars).sort((a, b) => chars[b].done.length - chars[a].done.length)[0];
    const c = chars[name] ?? { done: [], tracked: [] };
    const hidden = new Set(s.mapHidden ?? []); // hidden in the Map tab; numbers stay as there
    return activeQuests(data, { pinned: s.pinned?.[name] ?? [], tracked: c.tracked, done: c.done }).filter((q) => !hidden.has(q.slug));
  }

  async function compute() {
    if (!data || !view?.slug) return (marks = []);
    const minChance = getSettings().minChance ?? 0.1; // the Map tab's drop filter
    const groups = markersFor(data, view.slug, await active(), { minChance });
    const pct = (c) => `${(c * 100).toFixed(c < 0.1 ? 1 : 0)} %`;
    marks = groups.map((g) => {
      const q = data.quests[g.quest];
      const obj = q.objectives.find((o) => o.okey === g.spots[0].okey)?.label;
      const src = [...new Set(g.spots.map((sp) => `${sp.source ?? sp.how}${sp.chance != null ? ` ${pct(sp.chance)}` : ''}`))].slice(0, 3).join(', ');
      return { x: g.x, y: g.y, n: g.n, how: g.how, count: g.spots.length, label: obj ?? q.title, src };
    });
    // Map Pins first, so quest markers draw on top of them.
    const boxes = pinnedFor(data, view.slug, getSettings().mapPins ?? [], { minChance }).map((g) => ({
      x: g.x, y: g.y, how: g.kind === 'box' ? 'box' : 'item', label: g.label, img: g.img, count: g.spots.length, src: g.kind === 'item' ? pinLines(g).slice(0, 3).join(', ') : '',
    }));
    marks = [...boxes, ...marks];
    return marks;
  }

  const displayFor = (w, h) => gameDisplay(screen.getAllDisplays(), w, h, screen.getDisplayNearestPoint(screen.getCursorScreenPoint())) ?? screen.getPrimaryDisplay();

  const hide = () => layer.hide('quests');

  function draw() {
    if (!view?.open || view.lost || !view.slug || !marks.length) return hide();
    const siteSide = data?.maps.find((m) => m.slug === view.slug)?.w ?? 4096;
    const zoom = (view.s * siteSide) / (DEFAULT_SIDE * view.height);
    layer.show('quests', displayFor(view.width, view.height).bounds, { view, marks, zoom });
  }

  const fromCapture = (e) => /\/capture\.html$/.test(e.sender.getURL());

  ipcMain.handle('markers:maps', async (e) => {
    if (!fromCapture(e)) return null;
    await load();
    const out = {};
    for (const m of data?.maps ?? []) {
      if (!m.image) continue;
      const file = imageFile(path.join(dataDir, 'images'), m.image);
      const grey = await sharp(file).greyscale().resize(SIDE, SIDE).raw().toBuffer().catch(() => null);
      if (grey) out[m.slug] = { side: SIDE, siteSide: m.w, grey: new Uint8Array(grey.buffer, grey.byteOffset, grey.length) };
    }
    // When the capture window goes away (markers off, game closed), so do the markers.
    e.sender.once('destroyed', () => {
      view = null;
      hide();
    });
    return out;
  });

  ipcMain.on('markers:map', async (e, res) => {
    if (!fromCapture(e)) return;
    const slugChanged = res?.slug !== view?.slug;
    view = res;
    if (slugChanged || !marks.length) await compute();
    draw();
  });

  return {
    // Pins, character or progress changed.
    async refresh() {
      if (!data) await load();
      await compute();
      draw();
    },
    async reload() {
      await load();
      await this.refresh();
    },
  };
}
