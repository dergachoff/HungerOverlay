// Electron main process. The overlay is an ordinary always-on-top window:
// no hooks into the game process, no DLLs, no memory reads. The game must run
// in borderless-windowed mode for it to show on top.
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, shell, screen, protocol, net } from 'electron';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeProgress } from './progress.js';
import { imageFile } from './imagePath.js';
import { classifyMapResponse, mergeIndex } from './mapCapture.js';
import { loadQuestMarkers } from './questMarkersLoad.js';
import { createMarkers } from './markers/controller.js';
import { createJournal } from './journal/sync.js';
import { createQuestOverlay } from './markers/questOverlay.js';
import { createLayer } from './markers/layer.js';
import { createInputWatch } from './journal/keys.js';
import { createGameSaves, gameProgress, settingsWarnings, modeName } from './gameSaves.js';
import { seedData } from './dataDir.js';
import { createUpdater } from './updater.js';
import { pickBounds } from './windowBounds.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Packaged builds work in a writable copy of the shipped data (src/dataDir.js).
const DATA = app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(ROOT, 'data');
const SETTINGS = () => path.join(app.getPath('userData'), 'overlay-settings.json');
const SITE = 'https://hunger-companion.com/';
const REPO = 'CrimsonMods/HungerOverlay'; // GitHub Releases the updater reads (src/updater.js)

const HOTKEY_TOGGLE = 'Control+Shift+H';
const HOTKEY_CLICKTHROUGH = 'Control+Shift+L';
const HOTKEY_MARKERS = 'Control+Shift+M';

// hoimg://local/?p=/media/items/X.png -> data/images/<hash>.png.
// Only serves files from data/images; never touches the network.
protocol.registerSchemesAsPrivileged([{ scheme: 'hoimg', privileges: { standard: true, secure: true } }]);
function serveImages() {
  protocol.handle('hoimg', async (req) => {
    const p = new URL(req.url).searchParams.get('p');
    if (!p || !p.startsWith('/media/')) return new Response('bad request', { status: 400 });
    const file = imageFile(path.join(DATA, 'images'), p);
    const exists = await fs.stat(file).then(() => true, () => false);
    return exists ? net.fetch(pathToFileURL(file).href) : new Response('not downloaded', { status: 404 });
  });
}

let overlay;
let clickThrough = false;
let markers;
let journal; // quest progress read off the in-game Journal (src/journal)
let questOverlay; // quest markers on the in-game map (rides on the markers' capture)
let input; // one watcher process for the Journal key and whether the game is in front
let gameSaves; // the game's own save files: quests pinned in the game, Journal entries opened
let game = null; // gameProgress(): { [hero]: { pinned, seen } } as quest slugs
let updater; // new versions from GitHub Releases (portable exe only)
let settings = { bounds: null, opacity: 0.92, character: null, pinned: {}, stock: {}, mapPins: [], mapHidden: [], minChance: 0.1, autoUpdate: true };

const readJson = (p, fallback) => fs.readFile(p, 'utf8').then(JSON.parse).catch(() => fallback);
// One write at a time: overlapping writes to one file can leave the tail of a longer one behind.
let settingsWrite = Promise.resolve();
const saveSettings = () => (settingsWrite = settingsWrite.then(() => fs.writeFile(SETTINGS(), JSON.stringify(settings, null, 2))).catch(() => {}));

function createOverlay() {
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  const bounds = pickBounds(settings.bounds, areas, screen.getPrimaryDisplay().workArea);
  overlay = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: { preload: path.join(ROOT, 'src', 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  // 'screen-saver' level keeps it above borderless-windowed games.
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setOpacity(settings.opacity);
  overlay.loadFile(path.join(ROOT, 'src', 'overlay', 'index.html'));

  const persist = () => {
    settings.bounds = overlay.getBounds();
    saveSettings();
  };
  overlay.on('moved', persist);
  overlay.on('resized', persist);
}

function setClickThrough(on) {
  clickThrough = on;
  // forward: true keeps hover events flowing so the UI can still react.
  overlay.setIgnoreMouseEvents(on, { forward: true });
  overlay.webContents.send('overlay:clickthrough', on);
}

// Keeps the quest-marker responses your own page loads while you browse the Quest Tracker
// (see src/mapCapture.js). Reads response bodies through the DevTools protocol; it never
// sends a request itself. Returns the set of map slugs saved during this window's life.
function captureMapData(win) {
  const saved = new Set();
  const pending = new Map(); // requestId -> { hit, entry }
  let indexWrites = Promise.resolve();
  const dir = path.join(DATA, 'maps');
  // Every /api/ response the window sees, so a run that saves nothing can be diagnosed.
  const seen = [];
  let logTimer = null;
  const log = (entry) => {
    seen.push(entry);
    if (seen.length > 500) seen.shift();
    clearTimeout(logTimer);
    logTimer = setTimeout(async () => {
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      await fs.writeFile(path.join(dir, '_capture-log.json'), JSON.stringify(seen, null, 2)).catch(() => {});
    }, 500);
  };
  const dbg = win.webContents.debugger;
  try {
    dbg.attach('1.3');
  } catch (err) {
    log({ error: `debugger attach failed: ${err.message}` });
    return saved;
  }
  dbg.on('message', async (_e, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      const url = params.request?.url ?? '';
      if (!/^https:\/\/[^/]*hunger-companion\.com\/api\//.test(url)) return;
      const page = win.isDestroyed() ? '' : win.webContents.getURL();
      const hit = params.request.method === 'GET' ? classifyMapResponse(url, params.documentURL, page) : null;
      const entry = { url: url.replace(/\?.*$/, ''), method: params.request.method, type: params.type, documentURL: params.documentURL, page, kept: hit ? hit.file : null };
      log(entry);
      if (hit) pending.set(params.requestId, { hit, entry });
    } else if (method === 'Network.responseReceived') {
      const p = pending.get(params.requestId);
      if (p) p.entry.status = params.response?.status;
    } else if (method === 'Network.loadingFailed') {
      const p = pending.get(params.requestId);
      if (p) p.entry.error = params.errorText;
      pending.delete(params.requestId);
    } else if (method === 'Network.loadingFinished') {
      const p = pending.get(params.requestId);
      if (!p) return;
      pending.delete(params.requestId);
      const { hit, entry } = p;
      try {
        const { body, base64Encoded } = await dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId });
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
        JSON.parse(text); // only keep real JSON
        const file = path.join(dir, 'raw', ...hit.file.split('/'));
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, text);
        // One index update at a time: responses finish together and would overwrite each other.
        const indexFile = path.join(dir, 'index.json');
        indexWrites = indexWrites.then(async () =>
          fs.writeFile(indexFile, JSON.stringify(mergeIndex(await readJson(indexFile, null), hit), null, 2)));
        await indexWrites;
        if (hit.slug) saved.add(hit.slug);
        entry.saved = true;
        if (!win.isDestroyed()) win.setTitle(`Map data saved: ${[...saved].join(', ') || '…'} · close this window when done`);
      } catch (err) {
        entry.error = err.message;
      }
      log({ ...entry, done: true });
    }
  });
  dbg.sendCommand('Network.enable').catch((err) => log({ error: `Network.enable failed: ${err.message}` }));
  log({ note: 'capture started' });
  win.on('closed', () => {
    try {
      dbg.detach();
    } catch {}
  });
  return saved;
}

// Opens the real site in a persistent session so you can log in once.
// On close, copies only the site's own "hc*" local-storage keys (your
// tracker/progress) into data/progress.json.
function openProgressImport() {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      title: 'Log in, open each map in the Quest Tracker, then close this window',
      webPreferences: { partition: 'persist:hunger-companion', contextIsolation: true, sandbox: true },
    });
    const maps = captureMapData(win);
    win.on('page-title-updated', (e) => e.preventDefault());
    win.loadURL(SITE);
    let captured = null;
    const capture = async () => {
      try {
        if (!win.webContents.getURL().startsWith(SITE)) return;
        captured = await win.webContents.executeJavaScript(
          `Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('hc')).map(k => [k, localStorage.getItem(k)]))`,
        );
      } catch {}
    };
    win.webContents.on('did-finish-load', capture);
    win.on('close', (e) => {
      if (win._captured) return;
      e.preventDefault();
      capture().finally(async () => {
        win._captured = true;
        if (captured) {
          await fs.mkdir(DATA, { recursive: true });
          await fs.writeFile(path.join(DATA, 'progress.json'), JSON.stringify({ importedAt: new Date().toISOString(), keys: captured }, null, 2));
        }
        win.close();
        resolve({ keys: captured ? Object.keys(captured).length : 0, maps: [...maps] });
      });
    });
  });
}

ipcMain.handle('data:db', () => readJson(path.join(DATA, 'db.json'), null));
// Map slugs with saved quest-marker data (data/maps/<slug>.json).
ipcMain.handle('data:questMarkers', () => loadQuestMarkers(path.join(DATA, 'maps', 'raw')));
ipcMain.handle('data:maps', async () => Object.values((await readJson(path.join(DATA, 'maps', 'index.json'), null))?.maps ?? {}));
// Site import, with Journal syncs, hand marks and the game's own pins on top.
async function mergedProgress() {
  const decoded = decodeProgress(await readJson(path.join(DATA, 'progress.json'), null));
  return journal ? journal.merge(decoded) : decoded;
}
ipcMain.handle('data:progress', mergedProgress);

// The game's save files -> quest slugs, through the captured quest list's tags.
async function readGame(state) {
  const quests = await readJson(path.join(DATA, 'maps', 'raw', 'expedition', 'quests.en.json'), null);
  game = gameProgress(state, quests);
}
function gameState() {
  const st = gameSaves?.state();
  const heroes = Object.keys(game ?? {});
  const hero = (settings.character && game?.[settings.character]) ? settings.character : heroes.find((h) => game[h].pinned.length) ?? heroes[0] ?? null;
  const s = st?.settings;
  return {
    found: Boolean(st?.settings || heroes.length),
    hero,
    pinned: hero ? game[hero].pinned.length : 0,
    display: s ? { width: s.width, height: s.height, mode: modeName(s.fullscreenMode), culture: s.culture } : null,
    warnings: settingsWarnings(s),
  };
}
ipcMain.handle('game:get', gameState);
// Overlay-only pins and selected character (kept locally, never sent to the site).
ipcMain.handle('prefs:get', () => ({ character: settings.character, pinned: settings.pinned, stock: settings.stock, mapPins: settings.mapPins ?? [], mapHidden: settings.mapHidden ?? [], minChance: settings.minChance }));
ipcMain.on('prefs:set', (_e, prefs) => {
  if (typeof prefs?.character === 'string') settings.character = prefs.character;
  if (prefs?.pinned && typeof prefs.pinned === 'object') settings.pinned = prefs.pinned;
  if (prefs?.stock && typeof prefs.stock === 'object') settings.stock = prefs.stock;
  // Container types shown on the maps (slugs as in /containers/<slug>), for every character.
  if (Array.isArray(prefs?.mapPins)) settings.mapPins = prefs.mapPins.filter((x) => typeof x === 'string');
  // Quests whose markers are hidden on both maps (quest slugs), for every character.
  if (Array.isArray(prefs?.mapHidden)) settings.mapHidden = prefs.mapHidden.filter((x) => typeof x === 'string');
  // The maps' drop filter (Map tab and in-game map): leave out drops rarer than this.
  if (typeof prefs?.minChance === 'number' && prefs.minChance >= 0 && prefs.minChance <= 1) settings.minChance = prefs.minChance;
  saveSettings();
  questOverlay?.refresh();
});
ipcMain.handle('progress:import', async () => {
  const result = await openProgressImport();
  if (gameSaves) await readGame(gameSaves.state()); // the quest list (tags -> slugs) may be new
  overlay.webContents.send('progress:updated');
  questOverlay?.reload();
  return result;
});
ipcMain.handle('overlay:state', () => ({ clickThrough, opacity: settings.opacity, hotkeys: { toggle: HOTKEY_TOGGLE, clickThrough: HOTKEY_CLICKTHROUGH, markers: HOTKEY_MARKERS } }));
ipcMain.on('overlay:opacity', (_e, v) => {
  settings.opacity = Math.min(1, Math.max(0.3, Number(v) || 1));
  overlay.setOpacity(settings.opacity);
  saveSettings();
});
ipcMain.on('overlay:clickthrough', (_e, on) => setClickThrough(Boolean(on)));
ipcMain.on('overlay:hide', () => overlay.hide());
ipcMain.on('overlay:quit', () => app.quit());
ipcMain.on('open:external', (_e, url) => {
  if (typeof url === 'string' && url.startsWith(SITE)) shell.openExternal(url);
});
ipcMain.handle('update:get', () => ({ ...updater.state(), auto: settings.autoUpdate }));
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:restart', () => updater.restart());
ipcMain.on('update:auto', (_e, on) => {
  settings.autoUpdate = Boolean(on);
  saveSettings();
  updater.reschedule();
});

// One overlay at a time: launching again (e.g. double-clicking the slow-to-unpack portable exe
// twice) brings the running overlay forward instead of starting a second copy.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!overlay || overlay.isDestroyed()) return;
    overlay.show();
    overlay.focus();
  });
  // A failed start would otherwise leave a windowless process holding the lock above,
  // so every later launch would quit silently.
  app.whenReady().then(start).catch((err) => {
    dialog.showErrorBox('HUNGER Overlay could not start', err?.stack ?? String(err));
    app.quit();
  });
}

async function start() {
  if (app.isPackaged) await seedData(path.join(process.resourcesPath, 'data'), DATA, app.getVersion());
  serveImages();
  settings = { ...settings, ...(await readJson(SETTINGS(), {})) };
  createOverlay();
  updater = createUpdater({
    repo: REPO,
    current: app.getVersion(),
    // Set by the portable exe's launcher; absent from source, so updates stay off there.
    exe: app.isPackaged ? process.env.PORTABLE_EXECUTABLE_FILE ?? null : null,
    enabled: () => settings.autoUpdate,
    notify: (st) => overlay && !overlay.isDestroyed() && overlay.webContents.send('update:state', st),
    fetch: net.fetch, // follows the system proxy
    spawn: (exe) => spawn(exe, [], { detached: true, stdio: 'ignore' }).unref(),
    quit: () => app.quit(),
  });
  updater.start();
  input = createInputWatch({ title: () => settings.markers?.windowTitle ?? 'HUNGER' });
  // One click-through drawing window over the game for item badges and quest markers.
  const layer = createLayer({ BrowserWindow, dir: path.join(ROOT, 'src', 'markers') });
  // In-game item markers (src/markers): window capture + icon matching, off by default.
  markers = createMarkers({
    root: ROOT,
    dataDir: DATA,
    getSettings: () => settings,
    saveSettings,
    notify: (st) => overlay && !overlay.isDestroyed() && overlay.webContents.send('markers:state', st),
    teachChanged: () => overlay && !overlay.isDestroyed() && overlay.webContents.send('teach:changed'),
    layer,
    input,
  });
  questOverlay = createQuestOverlay({ dataDir: DATA, getSettings: () => settings, layer, getProgress: mergedProgress });
  markers.apply();
  journal = createJournal({
    dataDir: DATA,
    getSettings: () => settings,
    saveSettings,
    progressChanged: () => overlay && !overlay.isDestroyed() && overlay.webContents.send('progress:updated'),
    notify: (st) => overlay && !overlay.isDestroyed() && overlay.webContents.send('journal:state', st),
    sharedFrame: () => markers.grabFrame(),
    input,
    game: () => game,
  });
  journal.apply();
  // Quests pinned in the game and Journal entries opened, read from its save files whenever
  // they change. Read-only; the game process is never touched.
  gameSaves = createGameSaves({
    onChange: async (state) => {
      await readGame(state);
      if (overlay && !overlay.isDestroyed()) {
        overlay.webContents.send('progress:updated');
        overlay.webContents.send('game:state', gameState());
      }
      questOverlay?.refresh();
    },
  });
  await readGame(await gameSaves.readAll());
  gameSaves.start();
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('game:state', gameState());
  overlay.on('closed', () => app.quit());
  globalShortcut.register(HOTKEY_MARKERS, () => markers.toggle());
  globalShortcut.register(HOTKEY_TOGGLE, () => (overlay.isVisible() ? overlay.hide() : overlay.showInactive()));
  globalShortcut.register(HOTKEY_CLICKTHROUGH, () => setClickThrough(!clickThrough));
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  updater?.stop();
  updater?.applyOnQuit(); // a downloaded update replaces the exe, so the next launch is the new version
  journal?.stop();
  input?.stop();
  gameSaves?.stop();
});
app.on('window-all-closed', () => app.quit());
