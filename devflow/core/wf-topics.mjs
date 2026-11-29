// Informative cluster names (owner 29.11): a cluster is never named by a bare id root like R, V or D.
// Known roots have a fixed name; any other root is named after its first item's words.
const KNOWN = {
  R: 'Owner requests',
  V: 'Native widget',
  L: 'Measurements',
  gate: 'Quality gate',
  D: 'Verifiers',
  OW: 'Gate and categories',
  UI: 'Widget screens',
  K: 'Extras',
  W: 'Widget squares',
  X: 'Core split',
  O: 'Doctor checks',
  LP: 'Loading plaque',
  P: 'cpd preflight',
  Z: 'Progress band',
  Q: 'Owner queue',
  LK: 'Locked items',
  Y: 'Band concepts',
  N: 'Notifications',
  ST: 'Stage order',
  WL: 'Idle screen',
  C: 'Hooks',
  DP: 'Dashboard queue',
  OQ: 'Open questions',
  S: 'cpd explainer',
  PX: 'Mac checks',
  WQ: 'Widget queue',
  DQ: 'Pixel runs',
  A: 'Reduce and tests',
  T: 'Next step',
  OQD: 'Questions core',
  G: 'Monitoring',
};
export const OTHER_TOPIC = 'Smaller topics';
const rootOf = (id) =>
  String(id)
    .replace(/^(qa|dq)\./, '')
    .split('.')[0] || String(id);
const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Names every cluster root of a task: Map(root -> name). `items` = [{id, text}]. */
export function topicNames(items) {
  const first = new Map();
  for (const i of items) {
    const r = rootOf(i.id);
    if (!first.has(r) || (/^(qa|dq)\./.test(first.get(r).id) && !/^(qa|dq)\./.test(i.id)))
      first.set(r, i);
  }
  const out = new Map();
  for (const [r, i] of first) {
    const words = String(i.text ?? '')
      .replace(/^(WF-[A-Z]\s*:?\s*|Widget:\s*|Dashboard:\s*)/i, '')
      .trim();
    out.set(r, KNOWN[r] ?? (words.length > 2 ? clip(words, 22) : `Topic ${r}`));
  }
  return out;
}
export const topicRoot = rootOf;
