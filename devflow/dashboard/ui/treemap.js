// Pure helpers for the cluster treemap (SPO-639 K.d, approved canvas v18). No DOM here: tested in tests/dev-dashboard-treemap.test.ts.

export const MIN_ITEMS = 60; // a category below this stays a plain list
export const MIN_TOPICS = 2; // topics that have MIN_TOPIC_ITEMS+ items
export const MIN_TOPIC_ITEMS = 4;
const SQ = 12; // classic square, px
const GAP = 4;
/** The treemap is about 60% of the plain list (squares inside shrink), never below 110 px. */
export const clusterHeight = (n, width) => Math.max(110, Math.round(plainHeight(n, width) * 0.6));

/** Height the plain list needs: all squares wrapped in rows of `width`. */
export function plainHeight(n, width) {
  const cols = Math.max(1, Math.floor((width + GAP) / (SQ + GAP)));
  return Math.ceil(n / cols) * (SQ + GAP);
}

/** Cluster a category only when it is big enough, has real topics, and the treemap is shorter than the list. */
export function shouldCluster(groups, width = 400) {
  const n = [...groups.values()].reduce((a, l) => a + l.length, 0);
  if (n < MIN_ITEMS) return false;
  const big = [...groups.values()].filter((l) => l.length >= MIN_TOPIC_ITEMS).length;
  if (big < MIN_TOPICS) return false;
  return plainHeight(n, width) > clusterHeight(n, width) + 24;
}

/** Tile weight: square-root softened so a huge topic stays in proportion but does not swallow the others. */
export const weight = (count) => Math.sqrt(count);

/** Squarified treemap. `items` = [{key, value}], returns [{key, x, y, w, h}] covering W x H. */
export function squarify(items, W, H) {
  const list = items
    .filter((i) => i.value > 0)
    .map((i) => ({ ...i }))
    .sort((a, b) => b.value - a.value);
  const total = list.reduce((a, i) => a + i.value, 0);
  const out = [];
  let x = 0;
  let y = 0;
  let w = W;
  let hh = H;
  const scale = (W * H) / (total || 1);
  const rest = list.map((i) => ({ ...i, area: i.value * scale }));
  const worst = (row, side) => {
    const s = row.reduce((a, r) => a + r.area, 0);
    const mx = Math.max(...row.map((r) => r.area));
    const mn = Math.min(...row.map((r) => r.area));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  while (rest.length) {
    const side = Math.min(w, hh);
    const row = [rest.shift()];
    while (rest.length && worst([...row, rest[0]], side) <= worst(row, side))
      row.push(rest.shift());
    const s = row.reduce((a, r) => a + r.area, 0);
    if (w >= hh) {
      const cw = s / hh;
      let cy = y;
      for (const r of row) {
        const rh = r.area / cw;
        out.push({ key: r.key, x, y: cy, w: cw, h: rh });
        cy += rh;
      }
      x += cw;
      w -= cw;
    } else {
      const ch = s / w;
      let cx = x;
      for (const r of row) {
        const rw = r.area / ch;
        out.push({ key: r.key, x: cx, y, w: rw, h: ch });
        cx += rw;
      }
      y += ch;
      hh -= ch;
    }
  }
  return out;
}

/** Largest square size (3..14 px) at which all n squares fit in a tile of w x h below a header of `head` px. */
export function squareSize(n, w, h, head = 30) {
  for (let t = 14; t >= 3; t--) {
    const gp = t >= 9 ? 3 : 2;
    const cols = Math.max(1, Math.floor((w - 15 + gp) / (t + gp)));
    const rows = Math.ceil(n / cols);
    if (rows * (t + gp) - gp <= h - head - 6) return { size: t, gap: gp, fits: true };
  }
  return { size: 3, gap: 2, fits: false };
}

/** Topics below MIN_TOPIC_ITEMS fold into one "Smaller topics" tile so the treemap never fills with unreadable slivers. */
export function mergeSmall(groups, other = 'Smaller topics') {
  const out = new Map();
  const rest = [];
  for (const [k, l] of groups) {
    if (l.length >= MIN_TOPIC_ITEMS) out.set(k, l);
    else rest.push(...l);
  }
  if (rest.length) out.set(other, rest);
  return out;
}
