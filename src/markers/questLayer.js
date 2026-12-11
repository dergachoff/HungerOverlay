// Quest markers on the in-game map, drawn in the shared click-through layer over the game (layer.js).
// d: null (nothing to draw) or { view: { s, ox, oy, width, height } (site px → frame px), zoom (1 = default view),
//      marks: [{ x, y, n, how, count, label, src }] }; how 'box' is a pinned container, 'item' a pinned item where it is for sure: { x, y, how, label, img, count, src }.
import { PALETTE } from '../overlay/questmap.js';

const layer = document.getElementById('quests');

window.hoMarkers.onQuests((d) => {
  if (!d?.view || !d.marks?.length) {
    layer.replaceChildren();
    return;
  }
  const { view, marks } = d;
  const kx = window.innerWidth / view.width, ky = window.innerHeight / view.height;
  // Marker size follows the screen, not the zoom; labels only once zoomed in enough to have room.
  const em = Math.max(10, window.innerHeight * 0.011);
  const labels = d.zoom >= 2; // zoom relative to the default view
  const out = [];
  for (const m of marks) {
    const x = (view.ox + m.x * view.s) * kx, y = (view.oy + m.y * view.s) * ky;
    if (x < -50 || y < -50 || x > window.innerWidth + 50 || y > window.innerHeight + 50) continue;
    const el = document.createElement('div');
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.fontSize = `${em}px`;
    if (m.how === 'box' || m.how === 'item') {
      el.className = `qm ${m.how === 'box' ? 'box' : 'pin'}`;
      const tile = document.createElement('div');
      tile.className = 'tile';
      if (m.img) {
        const im = document.createElement('img');
        im.src = `hoimg://local/?p=${encodeURIComponent(m.img)}`;
        im.onerror = () => im.remove();
        tile.append(im);
      }
      if (m.count > 1) {
        const i = document.createElement('i');
        i.textContent = m.count;
        tile.append(i);
      }
      el.append(tile);
      if (labels) {
        const t = document.createElement('div');
        t.className = 'tag';
        t.textContent = m.src ? `${m.label} · ${m.src}` : m.label;
        el.append(t);
      }
      out.push(el);
      continue;
    }
    el.className = `qm${m.how === 'placed' ? ' dia' : ''}`;
    el.style.setProperty('--c', PALETTE[(m.n - 1) % PALETTE.length]);
    const dot = document.createElement('div');
    dot.className = 'dot';
    const b = document.createElement('b');
    b.textContent = m.n;
    dot.append(b);
    if (m.count > 1) {
      const i = document.createElement('i');
      i.textContent = m.count;
      dot.append(i);
    }
    el.append(dot);
    if (labels) {
      const t = document.createElement('div');
      t.className = 'tag';
      t.textContent = m.src ? `${m.label} · ${m.src}` : m.label;
      el.append(t);
    }
    out.push(el);
  }
  layer.replaceChildren(...out);
});
