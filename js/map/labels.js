// Text over the map: island names, tasks, selected and found notes. Labels that collide move or hide.
import { n as plural, t as translate } from '../i18n/index.js';
import { h } from '../ui/dom.js';
import { agoText, dueText, shorten } from './model.js';
import { clamp } from './world.js';

const NOTE_POOL = 14;
const MOST = 9;            // in a wide window this many of the largest islands get big names and choose their spot before tasks

export function createLabels(container, { onNote, onIsland }) {
  const root = h('div', { class: 'map-labels' });
  container.append(root);
  let islands = [];        // { key, el, island, count, size }
  let tasks = [];
  let notes = [];
  let fixed = [];
  const pool = Array.from({ length: NOTE_POOL }, () => {
    const item = { el: h('button', { class: 'map-label map-label--note', attrs: { type: 'button', hidden: true } }), house: null };
    item.el.addEventListener('click', () => item.house && onNote(item.house.id));
    root.append(item.el);
    return item;
  });

  // sizes are read only when the text or a class changes
  const measure = (item) => { item.size = [item.el.offsetWidth, item.el.offsetHeight]; };
  const write = (item, text) => {
    if (item.text === text) return;
    item.text = text;
    item.el.textContent = text;
    item.size = null;
  };
  const toggle = (item, name, on) => {
    if ((item[name] ??= false) === on) return;
    item[name] = on;
    item.el.classList.toggle(name, on);
    item.size = null;
  };
  const show = (item, x, y) => {
    const key = `${x},${y}`;
    if (item.at === key) return;
    item.at = key;
    item.el.style.visibility = '';
    item.el.style.transform = `translate(${x}px, ${y}px)`;
  };
  const hide = (item) => {
    if (item.at === null) return;
    item.at = null;
    item.el.style.visibility = 'hidden';
  };

  return {
    setIslands(topics, live) {
      for (const i of islands) i.el.remove();
      islands = topics.map((t) => {
        const el = h('button', { class: 'map-label', attrs: { type: 'button' }, on: { click: () => onIsland(t.key) } }, [
          h('b', { text: t.label }), h('span', { text: plural(t.count, '{n} note, {ago}', '{n} notes, {ago}', { ago: agoText(t.age) }) }),
        ]);
        el.style.visibility = 'hidden';     // until it is first placed
        root.append(el);
        const item = { key: t.key, el, island: live.get(t.key), count: t.count };
        toggle(item, 'map-label--small', t.count < 12);
        return item;
      });
    },
    setTasks(boats) {
      for (const t of tasks) t.el.remove();
      tasks = boats.map((boat) => {
        const el = h('button', {
          class: `map-label map-label--task${boat.late ? ' map-label--late' : ''}`, attrs: { type: 'button' },
          on: { click: () => (boat.list.length > 1 ? onIsland(boat.island.key) : onNote(boat.list[0].note.id)) },
        });
        el.style.visibility = 'hidden';
        root.append(el);
        const n = boat.list.length;
        const when = dueText(boat.days);
        return {
          el, boat,
          far: boat.late ? plural(n, '{n} task late', '{n} tasks late') : n > 1 ? plural(n, '{n} task, first {when}', '{n} tasks, first {when}', { when }) : translate('1 task, {when}', { when }),
          near: n > 1 ? null : translate('{title}, {when}', { title: shorten(boat.list[0].title, 34), when }),
        };
      });
    },
    /** Houses that get a label; the first ones have priority. */
    setNotes(houses, selectedId) {
      notes = houses.slice(0, NOTE_POOL);
      pool.forEach((item, i) => {
        const house = notes[i] ?? null;
        item.house = house;
        item.el.hidden = !house;
        if (!house) return;
        write(item, shorten(house.note.title, house.id === selectedId ? 46 : 32));
        toggle(item, 'is-selected', house.id === selectedId);
      });
    },
    setObstacles(rects) { fixed = rects.map((r) => [r.left, r.top, r.right, r.bottom]); },
    /** @param {{ W, H, project, distance, widest, yaw, target, focusKey, reading }} v */
    place(v) {
      const boxes = fixed.slice();
      const put = (item, p, lift, { force = false, tries = 5 } = {}) => {
        if (!p || p[0] < -10 || p[0] > v.W + 10 || p[1] < -20 || p[1] > v.H + 60) return hide(item);
        if (!item.size) measure(item);
        const [w, h2] = item.size;
        const x0 = clamp(p[0] - w / 2, 4, Math.max(4, v.W - w - 4));
        const y0 = p[1] - h2 - lift;
        let x = x0;
        let y = y0;
        const clash = () => boxes.some((b) => x < b[2] && x + w > b[0] && y < b[3] && y + h2 > b[1]);
        if (!force) {
          // slide sideways first, then move up
          for (let i = 1; i <= tries * 3 && clash(); i += 1) {
            const side = [0, 0.32, -0.32][i % 3];
            x = clamp(x0 + side * w, 4, Math.max(4, v.W - w - 4));
            y = y0 - Math.floor(i / 3) * h2 * 0.6;
          }
          if (y < 4 || clash()) return hide(item);
        }
        const stem = Math.round(clamp(p[0] - x, 4, w - 4));
        if (item.stem !== stem) {
          item.stem = stem;
          item.el.style.setProperty('--stem', `${stem}px`);
        }
        show(item, Math.round(x), Math.round(y));
        boxes.push([x - 2, y - 2, x + w + 2, y + h2 + 2]);
        return undefined;
      };
      for (const item of pool) if (item.house) put(item, v.project(item.house.x, item.house.y + item.house.height, item.house.z), 12);
      const near = v.distance < v.widest * 0.55;
      const first = clamp(Math.round(v.W / 170), 3, MOST);
      const names = (list, offset) => list.forEach((item, i) => {
        const a = item.island;
        toggle(item, 'map-label--mini', v.distance > v.widest * 0.62 && (item.count < 12 || i + offset >= first));
        const covers = (v.reading && v.distance < 60) || (v.focusKey === item.key && v.distance < 40);
        put(item, covers ? null : v.project(a.x - Math.sin(v.yaw) * a.r * 0.3, a.top * 0.72 + 0.8, a.z - Math.cos(v.yaw) * a.r * 0.3), 2, { tries: 2 });
      });
      names(islands.slice(0, first), 0);
      for (const item of tasks) {
        write(item, near && item.near ? item.near : item.far);
        const b = item.boat;
        const visible = !b.hidden && v.distance > 24 && (!near || Math.hypot(b.x - v.target.x, b.z - v.target.z) < v.distance * 0.6);
        put(item, visible ? v.project(b.x, 4.6, b.z) : null, 12);
      }
      names(islands.slice(first), first);
    },
    remeasure() { for (const i of [...islands, ...tasks, ...pool]) i.size = null; },
    dispose() { root.remove(); },
  };
}
