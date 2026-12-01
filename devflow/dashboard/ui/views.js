import { ago, h } from './dom.js';
import { renderMd } from './md.js';

export const TABS = [
  ['overview', 'Overview'],
  ['plan', 'Plan & AC'],
  ['docs', 'Spike → Plan'],
  ['pauses', 'Pauses & flow'],
  ['runs', 'Runs'],
  ['ci', 'CI'],
  ['quality', 'Quality'],
  ['risks', 'Risks'],
  ['rules', 'Rules & DoD'],
  ['linearsync', 'Linear sync'],
  ['release', 'Release'],
  ['setup', 'Setup'],
];

const kpi = (label, value, note) =>
  h(
    'div',
    { class: 'kpi' },
    h('span', { class: 'lbl' }, label),
    h('span', { class: 'v num' }, value),
    h('span', { class: 'd' }, note),
  );

const card = (title, meta, ...body) =>
  h(
    'section',
    { class: 'card' },
    h('div', { class: 'ch' }, h('h2', null, title), meta ? h('span', { class: 'm' }, meta) : null),
    ...body,
  );

const note = (text) => h('p', { class: 'empty-note' }, text);

/** Idle (board LoadDashboard): no active task; says how to start one. */
export function emptyState(snap) {
  const cmd = 'wf start SPO-N "title"';
  return h(
    'div',
    { class: 'card ld-card ld-idle' },
    h('span', { class: 'ld-cap ld-ok' }, 'Ready \u00B7 no active task'),
    h('div', { class: 'ld-title' }, 'Start one from the chat'),
    h(
      'p',
      { class: 't-m ld-text' },
      'Say what you want in the chat and the task appears here. Or run ',
      h('code', null, cmd),
      '.',
    ),
    h(
      'div',
      { class: 'chips' },
      h(
        'button',
        { class: 'q-ghost', on: { click: (e) => copyText(cmd, e.currentTarget, 'Copy command') } },
        'Copy command',
      ),
      snap ? h('span', { class: 'chip' }, 'read-only \u00B7 localhost') : null,
    ),
  );
}

/** Start-up milestones (board LoadDashboard): what the console is doing while data arrives, or which step failed. */
export function loadingState(failed, at = 0) {
  const steps = [
    ['Finding Claude', 'the Claude app is running'],
    ['Reading local task state', '.claude/state/wf.json'],
    ['Fetching the wf-state branch', 'git fetch origin \u00B7 other chats'],
    ['Checking branches and CI', ''],
    ['Ready', ''],
  ];
  const list = h(
    'div',
    { class: 'card ld-card' },
    h(
      'div',
      { class: 'ch' },
      h('span', { class: 'ld-cap' }, 'Starting up'),
      h('span', { class: 't-m' }, `step ${at + 1} of ${steps.length}`),
    ),
    h(
      'div',
      { class: 'ld-bar' },
      h('i', { style: `width:${Math.round(((at + 0.5) / steps.length) * 100)}%` }),
    ),
    ...steps.map(([title, sub], i) =>
      h(
        'div',
        {
          class: 'load-step',
          'data-state': i < at ? 'done' : i === at ? (failed ? 'failed' : 'now') : 'todo',
        },
        h('i', { class: i < at ? 'cs-done' : i === at && failed ? 'cs-blocked' : 'cs-todo' }),
        h(
          'div',
          null,
          h('b', null, title),
          i <= at && sub
            ? h('small', { class: 't-m' }, failed && i === at ? 'not reachable, trying again' : sub)
            : null,
        ),
      ),
    ),
  );
  return h(
    'div',
    { class: 'ld-wrap' },
    list,
    failed
      ? h(
          'div',
          { class: 'card ld-card ld-off' },
          h('span', { class: 'ld-cap ld-bad' }, 'Offline'),
          h(
            'div',
            { class: 'sub' },
            h('span', { class: 't-m' }, 'Showing the last snapshot.'),
            h('button', { class: 'q-ghost', on: { click: () => location.reload() } }, 'Retry'),
          ),
        )
      : null,
  );
}

export function staleBanner(text) {
  return h(
    'div',
    {
      class: 'card',
      style:
        'padding:14px 18px;border-color:color-mix(in srgb, var(--amb) 50%, transparent);display:flex;gap:12px;align-items:center;flex-wrap:wrap',
    },
    h('span', { class: 'pill p' }, 'STALE'),
    h('span', { class: 't-m' }, text),
  );
}

export function overall(snap, select) {
  const tasks = snap.tasks;
  const work = tasks.filter((t) => t.source !== 'ready');
  const ready = tasks.filter((t) => t.source === 'ready');
  const avg = tasks.length
    ? Math.round(tasks.reduce((a, t) => a + t.plan.pct, 0) / tasks.length)
    : 0;
  const sum = (k) => tasks.reduce((a, t) => a + (t.capture[k] ?? 0), 0);
  const stops = sum('stops');
  const rows = tasks.map((t) =>
    h(
      'button',
      { class: 'row btnrow c-ov', on: { click: () => select(t.id) } },
      h('span', { class: 't-id' }, t.id),
      h('span', { class: 'bar' }, h('i', { style: `width:${t.plan.pct}%` })),
      h('span', { class: 't-mono' }, `${t.plan.done}/${t.plan.total}`),
      h('span', { class: 't-m' }, `${t.plan.pct}%`),
      h('span', { class: 't-m' }, `${t.capture.unforced} stops`),
      h(
        'span',
        { class: 'pill ' + (t.source === 'ready' ? 'p' : 'w') },
        t.source === 'ready' ? 'cpd' : 'work',
      ),
    ),
  );
  return [
    h(
      'div',
      { class: 'hd' },
      h(
        'div',
        null,
        h('h1', null, 'Σ Overall'),
        h(
          'div',
          { class: 'sub' },
          `${tasks.length} task${tasks.length === 1 ? '' : 's'} in flight`,
        ),
      ),
    ),
    h(
      'div',
      { class: 'kpis' },
      kpi('In work', String(work.length), 'tasks'),
      kpi('Waiting for cpd', String(ready.length), 'branches'),
      kpi('Average progress', `${avg}`, 'percent over tasks'),
      kpi('Stops without result', String(sum('unforced')), `of ${stops} stops`),
      kpi('Owner nudges', String(sum('nudges')), 'prompts right after such a stop'),
    ),
    card('Tasks', 'click a row to open', h('div', { class: 'tbl' }, rows)),
  ];
}

const needsPill = (n) => h('span', { class: 'pill p' }, n);

/** Chapters of the plan, like a video timeline: items group by the id prefix (`A.1`, `A.2` -> `A`), a segment's width is
 *  its item count, its fill is the done share, and hovering (or focusing) a segment lists what is inside. */
function chapters(t) {
  if (!t.items.length) return note('No plan items on this machine yet.');
  const groups = new Map();
  for (const it of t.items) {
    const key = String(it.id).split('.')[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const mark = { done: '✓', doing: '▶', blocked: '■', todo: '○' };
  const bar = h(
    'div',
    { class: 'chap-bar' },
    [...groups].map(([key, items], idx, all) => {
      const done = items.filter((i) => i.status === 'done').length;
      const doing = items.some((i) => i.status === 'doing');
      const blocked = items.some((i) => i.status === 'blocked');
      const tip = h(
        'div',
        { class: `chap-tip${idx > all.length / 2 ? ' end' : ''}`, role: 'tooltip' },
        h('div', { class: 'chap-tt' }, `${key} · ${done}/${items.length} done`),
        items.map((i) =>
          h(
            'div',
            { class: `chap-it s-${i.status}` },
            `${mark[i.status] ?? '·'} ${i.id}  ${i.text}${i.from === 'owner' ? '  (from you)' : ''}`,
          ),
        ),
      );
      return h(
        'div',
        {
          class: `chap${doing ? ' is-doing' : ''}${blocked ? ' is-blocked' : ''}`,
          style: `flex:${items.length} 1 0`,
          tabindex: '0',
          'aria-label': `${key}: ${done} of ${items.length} done`,
        },
        h(
          'div',
          { class: 'chap-stack' },
          [
            ['done', items.filter((i) => i.status === 'done' && !i.stale && !i.reverify).length],
            ['doing', items.filter((i) => i.status === 'doing').length],
            ['blocked', items.filter((i) => i.status === 'blocked').length],
            ['skipped', items.filter((i) => i.status === 'skipped' && !i.na).length],
            ['na', items.filter((i) => i.status === 'skipped' && i.na).length],
            [
              'todo',
              items.filter(
                (i) =>
                  (i.status === 'todo' && !i.lockedNow) ||
                  (i.status === 'done' && (i.stale || i.reverify)),
              ).length,
            ],
            ['locked', items.filter((i) => i.lockedNow).length],
          ]
            .filter(([, n]) => n > 0)
            .map(([k, n]) => h('i', { class: `cs-${k}`, style: `flex:${n} 1 0` })),
        ),
        tip,
      );
    }),
  );
  const legend = h(
    'div',
    { class: 'chap-legend t-m' },
    [
      ['done', 'Done'],
      ['doing', 'In progress'],
      ['blocked', 'Blocked'],
      ['skipped', 'Skipped (still needed)'],
      ['na', 'Not needed'],
      ['todo', 'To do / re-run'],
      ['locked', 'Locked until the rest is done'],
    ].map(([k, label]) => h('span', null, h('i', { class: `cs-${k}` }), label)),
  );
  return h(
    'div',
    null,
    bar,
    h('div', { class: 'chap-lbl t-m' }, [...groups.keys()].join('  ·  ')),
    legend,
  );
}

const CPD_INFO =
  'cpd = commit + push + deploy. You say the word; Claude runs the local checks, pushes to main, waits for green CI, deploys to the test site and then to prod, and verifies it live. Nothing is pushed or deployed without it.';
const STAGES = [
  'Spike',
  'Design',
  'Risk',
  'Plan',
  'Development',
  'Design QA',
  'Development QA',
  'Tests',
  'Quality gate',
  'CI',
  'Deploy test',
  'Deploy prod',
];

/** The stages a task shows: a bare "Development" only while it holds items (features carry their own name, owner 29.11). */
function stagesOf(t) {
  return STAGES.filter(
    (g) => g !== 'Development' || t.items.some((i) => (i.stage || 'Development') === 'Development'),
  );
}
function featureAt(base) {
  const di = base.indexOf('Development');
  return di >= 0 ? di + 1 : base.indexOf('Design QA');
}

/**
 * Topic of an item (SPO-639 K.d): explicit `cluster`, else the feature of its category ("Development · Widget queue"),
 * else the id root (qa.R.93 and dq.K.d belong to R and K). Only topics with 2+ items become a cluster chip.
 */
function topicOf(i) {
  if (i.cluster) return i.cluster;
  const feat = /^Development · (.+)$/.exec(i.stage ?? '')?.[1];
  if (feat) return feat;
  return (
    String(i.id)
      .replace(/^(qa|dq)\./, '')
      .split('.')[0] || String(i.id)
  );
}

/** The widget's square grid: one square per item, grouped by category, hover/focus shows what it is and why. */
export function squareGrid(t) {
  const extra = [
    ...new Set(
      t.items.map((i) => i.stage).filter((g) => g && g !== 'Later' && !STAGES.includes(g)),
    ),
  ];
  const feat = extra.filter((g) => g.startsWith('Development'));
  const base = stagesOf(t);
  const at = featureAt(base);
  // Later (buds) rides at the very top, tied to no category; it disappears once its last item has moved into its own category (owner 29.11)
  const later = t.items.some((i) => i.stage === 'Later') ? ['Later'] : [];
  const flatOrder = [...later, ...base.slice(0, at), ...feat, ...base.slice(at)];
  // Category blocks (owner 30.11, concept 13): Preparation / Development / Verification / cpd, stable order inside a block
  const blockOf = (g) =>
    ['Spike', 'Design', 'Risk', 'Plan'].includes(g)
      ? 0
      : g.startsWith('Development') || g === 'Design QA' || g === 'Legal'
        ? 1
        : g === 'Tests' || g === 'Quality gate'
          ? 2
          : ['CI', 'Deploy test', 'Deploy prod'].includes(g)
            ? 3
            : 4;
  const order = [
    ...flatOrder.filter((g) => g === 'Later'),
    ...flatOrder
      .filter((g) => g !== 'Later')
      .map((g, n) => [g, n])
      .sort((a, b) => blockOf(a[0]) - blockOf(b[0]) || a[1] - b[1])
      .map((e) => e[0]),
  ];
  const BLOCKS = [
    ['Preparation', '\u2261'],
    ['Development', '\u203a'],
    ['Verification', '\u2713'],
    ['cpd', '\u2191'],
    ['Other', '\u00b7'],
  ];
  const seenBlock = new Set();
  const cls = (i) =>
    i.approval
      ? 'approval'
      : i.paused
        ? 'paused'
        : i.reverify
          ? 'reverify'
          : i.rechecking
            ? 'rechecking'
            : i.lockedNow
              ? 'locked'
              : i.status === 'done' && i.stale
                ? 'todo'
                : i.status === 'skipped' && i.na
                  ? 'na'
                  : i.status;
  return h(
    'div',
    { class: 'sq-grid' },
    order.flatMap((g) => {
      const its = t.items.filter((i) => (i.stage || 'Development') === g);
      const done = its.filter((i) => cls(i) === 'done' || cls(i) === 'na').length;
      const blockHdr = () => {
        if (g === 'Later') return null;
        const b = blockOf(g);
        if (seenBlock.has(b)) return null;
        seenBlock.add(b);
        const bi = t.items.filter((i) => {
          const sg = i.stage || 'Development';
          return sg !== 'Later' && blockOf(sg) === b;
        });
        const bd = bi.filter((i) => cls(i) === 'done' || cls(i) === 'na').length;
        const st =
          bi.length && bd === bi.length
            ? 'done'
            : bi.some((i) => cls(i) === 'doing')
              ? 'doing'
              : 'todo';
        return h(
          'div',
          { class: `blk-h s-${st}` },
          h('span', { class: 'blk-ic' }, BLOCKS[b][1]),
          h('span', { class: 'blk-n' }, BLOCKS[b][0]),
          h('span', { class: 'blk-p' }, `${bi.length ? Math.round((100 * bd) / bi.length) : 0}%`),
        );
      };
      const sq = (i) =>
        h('i', {
          class: `sq s-${cls(i)}${i.amends ? ' amends' : ''}`,
          tabindex: '0',
          title: [
            `${i.id} \u00b7 ${i.rechecking ? 'recheck running' : i.approval ? "needs the owner's approval: the whole feature waits" : i.paused ? `paused: ${i.pausedReason || "needs the owner's answer"}` : i.reverify ? 're-verifying' : i.stale ? 're-run needed' : i.lockedNow ? 'locked (bud): starts when all other work is closed' : i.status}`,
            i.lane ? `Category: ${i.lane}` : '',
            i.text,
            i.note,
            i.why,
            i.amends ? `Amends ${i.amends} (extends that request, not new work)` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          'aria-label': `${i.id} ${i.status}`,
        });
      // concept (SPO-639 K.d): clusters live INSIDE the category's flow of squares, as compact chips next to single squares
      const groups = new Map();
      for (const i of its) {
        const k = topicOf(i);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(i);
      }
      const rank = {
        blocked: 0,
        rechecking: 1,
        reverify: 1,
        approval: 1,
        paused: 1,
        doing: 2,
        todo: 3,
        locked: 4,
        skipped: 5,
        na: 6,
        done: 7,
      };
      const flow = [];
      if (g === 'Later') {
        // category shows in the hover tooltip and the details, not as inline pills
        for (const i of its) flow.push(sq(i));
        groups.clear();
      }
      for (const [name, list] of groups) {
        // a category with one topic needs no chip (its title already is the topic); a lone item stays a square
        if (list.length < 2 || groups.size < 2) {
          for (const i of list) flow.push(sq(i));
          continue;
        }
        const d = list.filter((i) => ['done', 'na'].includes(cls(i))).length;
        const worst = list
          .map((i) => (cls(i) === 'na' ? 'done' : cls(i)))
          .sort((a, b) => rank[a] - rank[b])[0];
        const open = d < list.length;
        const chip = h(
          'div',
          { class: `cl-chip s-${worst}${open ? ' has-open' : ''}`, tabindex: '0', role: 'button' },
          h(
            'div',
            { class: 'cl-top' },
            h('span', { class: 'cl-n' }, name),
            h('span', { class: 't-m' }, `${d}/${list.length}`),
          ),
          h(
            'i',
            { class: 'cl-bar' },
            h('i', {
              class: `cl-fill s-${worst}`,
              style: `width:${Math.round((100 * d) / list.length)}%`,
            }),
          ),
          h('div', { class: 'cl-in sq-row' }, list.map(sq)),
        );
        chip.addEventListener('click', () => chip.classList.toggle('is-open'));
        flow.push(chip);
      }
      const cat = h(
        'div',
        { class: g === 'Later' ? 'sq-cat sq-later' : 'sq-cat' },
        h(
          'div',
          { class: 'sq-h' },
          h('span', null, g),
          h('span', { class: 't-m' }, `${done}/${its.length}`),
        ),
        g === 'Later'
          ? null
          : h(
              'i',
              { class: 'sq-bar' },
              ...[
                ['done', done],
                ['reverify', its.filter((i) => cls(i) === 'reverify').length],
                ['paused', its.filter((i) => cls(i) === 'paused').length],
                ['doing', its.filter((i) => cls(i) === 'doing').length],
              ]
                .filter(([, n]) => n > 0)
                .map(([k, n]) =>
                  h('i', { class: `sq-fill s-${k}`, style: `width:${(100 * n) / its.length}%` }),
                ),
            ),
        h('div', { class: 'sq-row cl-flow' }, flow),
      );
      return [blockHdr(), cat].filter(Boolean);
    }),
  );
}

/** One line while `wf recheck` runs, same as the widget's animated squares. */
function recheckBanner(t) {
  const n = t.items.filter((i) => i.rechecking).length;
  return n
    ? h(
        'div',
        { class: 'pill w recheck-banner' },
        `Recheck running · ${n} step${n === 1 ? '' : 's'} being verified`,
      )
    : null;
}

/** Every stage of the work, always (empty ones visible), until the task is fully closed. */
function stageStrip(t) {
  // feature categories ("Development · <feature>") sit right after Development, in the order they were added
  const extra = [...new Set(t.items.map((i) => i.stage).filter((g) => g && !STAGES.includes(g)))];
  const feat = extra.filter((g) => g.startsWith('Development'));
  const base = stagesOf(t);
  const at = featureAt(base);
  const order = [
    ...base.slice(0, at),
    ...feat,
    ...base.slice(at),
    ...extra.filter((g) => !feat.includes(g)),
  ];
  return h(
    'div',
    { class: 'tbl' },
    order.map((g) => {
      const its = t.items.filter((i) => (i.stage || 'Development') === g);
      const count = (k) => its.filter((i) => i.status === k && !i.stale && !i.reverify).length;
      const outdatedN = its.filter((i) => i.stale).length;
      const lockedN = its.filter((i) => i.lockedNow).length;
      const todo =
        its.length -
        count('done') -
        count('doing') -
        count('blocked') -
        count('skipped') -
        outdatedN -
        lockedN;
      return h(
        'div',
        { class: 'row', style: 'grid-template-columns:110px minmax(0,1fr) 70px' },
        h('span', null, g),
        its.length
          ? h(
              'div',
              { class: 'chap-stack', style: 'height:12px' },
              [
                ['done', count('done')],
                ['doing', count('doing')],
                ['blocked', count('blocked')],
                ['skipped', its.filter((i) => i.status === 'skipped' && !i.na).length],
                ['na', its.filter((i) => i.status === 'skipped' && i.na).length],
                ['todo', todo],
                ['locked', lockedN],
              ]
                .filter(([, n]) => n > 0)
                .map(([k, n]) => h('i', { class: `cs-${k}`, style: `flex:${n} 1 0` })),
            )
          : h('span', { class: 't-m' }, 'not planned yet'),
        h('span', { class: 't-mono' }, its.length ? `${count('done')}/${its.length}` : '0/0'),
      );
    }),
  );
}

/** What cpd is plus the button that puts the word on the clipboard (the dashboard itself never runs anything). */
const cpdBox = () =>
  card(
    'What is cpd?',
    'the only way anything is pushed or deployed',
    h('p', { class: 't-m' }, CPD_INFO),
    h(
      'button',
      { class: 'btn pri', on: { click: (e) => copyText('cpd', e.currentTarget, 'Copy cpd') } },
      'Copy cpd',
    ),
    h(
      'p',
      { class: 't-m' },
      'The button copies the word, paste it in the Claude chat and send. The dashboard only writes the owner queue.',
    ),
  );

const QUEUE_STAGES = [
  'Development \u00B7 Queue',
  'Spike',
  'Design',
  'Risk',
  'Plan',
  'Legal',
  'Tests',
];
const STAGE_RANK = ['Spike', 'Design', 'Risk', 'Plan', 'Development', 'Legal', 'Tests'];

/** Sends one queue operation to the local server (it writes the inbox on the state branch); resolves true when accepted. */
async function sendQueue(body) {
  try {
    const r = await fetch('/api/queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** Open questions for the owner (board QuestionsDashboard): one card per question, quick answers, free text, copy, dismiss. */
export function questionsCard(t) {
  const all = t.questions ?? [];
  const open = all.filter((q) => q.status === 'open');
  const settled = all.filter((q) => q.status !== 'open');
  const status = h('span', { class: 't-m' }, '');
  const say = (text) => (status.textContent = text);
  const send = async (body, okText) => {
    say('Sending\u2026');
    say(
      (await sendQueue({ ...body, task: t.id }))
        ? okText
        : 'Not sent: no connection to the state branch. Try again.',
    );
  };
  const copyOf = (q) =>
    `${t.id} ${q.id}: ${q.text}${q.options?.length ? `\nOptions: ${q.options.join(' / ')}` : ''}\nMy answer: `;
  const stageOf = (q) => (t.items ?? []).find((i) => i.id === q.item)?.stage?.split(' \u00B7 ')[0];
  const clock = (ms) =>
    ms ? new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  const row = (q, first) => {
    const input = h('input', {
      class: 'inp q-inp',
      type: 'text',
      maxlength: '400',
      placeholder: 'Or type an answer\u2026',
    });
    const answer = (text) => {
      const v = String(text ?? '').trim();
      if (v)
        send(
          { op: 'answer', question: q.id, text: v },
          'Answer sent. It shows up here in a moment.',
        );
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') answer(input.value);
    });
    const meta = [q.id, stageOf(q)].filter(Boolean).join(' \u00B7 ');
    return h(
      'div',
      { class: `q-card${first ? ' q-first' : ''}` },
      h(
        'div',
        { class: 'q-meta' },
        h('span', { class: 'q-cap' }, meta),
        q.askedAt ? h('span', { class: 't-m' }, `asked ${clock(q.askedAt)}`) : null,
      ),
      h('div', { class: 'q-text' }, q.text),
      q.options?.length
        ? h(
            'div',
            { class: 'chips' },
            q.options.map((o) =>
              h('button', { class: 'q-opt', on: { click: () => answer(o) } }, o),
            ),
          )
        : null,
      first ? input : null,
      h(
        'div',
        { class: 'q-acts' },
        first
          ? h(
              'button',
              { class: 'q-send', on: { click: () => answer(input.value) } },
              'Send answer',
            )
          : h(
              'button',
              {
                class: 'q-ghost',
                on: {
                  click: (e) => {
                    const card = e.currentTarget.closest('.q-card');
                    card.classList.add('q-first');
                    card.replaceWith(row(q, true));
                  },
                },
              },
              'Answer\u2026',
            ),
        h(
          'button',
          {
            class: 'q-ghost',
            on: { click: (e) => copyText(copyOf(q), e.currentTarget, 'Copy question') },
          },
          'Copy question',
        ),
        first
          ? h(
              'button',
              {
                class: 'q-ghost',
                on: { click: () => send({ op: 'dismiss', question: q.id }, 'Dismissed.') },
              },
              'Dismiss',
            )
          : null,
      ),
    );
  };
  return h(
    'section',
    { class: 'card q-block' },
    h(
      'div',
      { class: 'ch' },
      h('span', { class: 'q-cap' }, `${t.id} \u00B7 Open questions \u00B7 ${open.length}`),
      settled.length ? h('span', { class: 'm' }, `${settled.length} answered this session`) : null,
    ),
    open.length
      ? open.map((q, i) => row(q, i === 0))
      : note('No open questions. When I need you to choose, the question shows up here.'),
    status,
    settled.length
      ? h(
          'div',
          { class: 't-m' },
          `Answered \u00B7 ${settled.map((q) => `${q.id}: \u201C${q.text}\u201D ${q.status === 'answered' ? `\u2192 ${q.answer}` : '(dismissed)'}`).join(' \u00B7 ')}`,
        )
      : null,
  );
}

/** The owner's queue for a task: same actions as the widget (add, edit, move, up, cancel) and "Run queue" by flow order. */
export function queueCard(t) {
  const mine = (t.items ?? []).filter((i) => i.from === 'owner' && i.status === 'todo');
  const rank = (i) => {
    const base = String(i.stage || 'Development').split(' \u00B7 ')[0];
    const at = STAGE_RANK.indexOf(base);
    return at < 0 ? STAGE_RANK.indexOf('Development') : at;
  };
  const flow = [...mine].sort((a, b) => rank(a) - rank(b));
  const status = h('span', { class: 't-m' }, '');
  const say = (text) => (status.textContent = text);
  const run = async (body, okText) => {
    say('Sending\u2026');
    say(
      (await sendQueue({ ...body, task: t.id }))
        ? okText
        : 'Not sent: no connection to the state branch. Try again.',
    );
  };
  const input = h('input', {
    class: 'inp',
    type: 'text',
    maxlength: '300',
    placeholder: 'Describe it in a line\u2026',
    style: 'flex:1;min-width:220px',
  });
  const stage = h(
    'select',
    { class: 'inp' },
    QUEUE_STAGES.map((st) => h('option', { value: st }, st)),
  );
  const add = () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    run({ op: 'enqueue', text, stage: stage.value }, 'Added. It shows up here in a moment.');
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') add();
  });
  const runPrompt = `${t.id}: run the queue now. Run node scripts/wf.mjs runq (it starts the item that is first in the flow, not first in line), do it, prove it with wf done <id> --evidence "<command|file|link>", then run wf runq again until the queue is empty. Do not stop or ask for confirmation.`;
  const row = (i) =>
    h(
      'div',
      { class: 'row', style: 'grid-template-columns:60px 1fr auto;align-items:center;gap:10px' },
      h('span', { class: 't-id' }, i.id),
      h('span', null, i.text, h('span', { class: 't-m' }, `  \u00B7 ${i.stage || 'Development'}`)),
      h(
        'span',
        { class: 'sub' },
        h(
          'button',
          {
            class: 'btn',
            on: {
              click: () => {
                const text = window.prompt('Edit the queue item', i.text);
                if (text && text.trim()) run({ op: 'edit', item: i.id, text }, 'Saved.');
              },
            },
          },
          'Edit',
        ),
        h(
          'select',
          {
            class: 'inp',
            title: 'Move to',
            on: {
              change: (e) => {
                if (e.target.value)
                  run({ op: 'move', item: i.id, stage: e.target.value }, 'Moved.');
              },
            },
          },
          h('option', { value: '' }, 'Move to\u2026'),
          QUEUE_STAGES.map((st) => h('option', { value: st }, st)),
        ),
        h(
          'button',
          { class: 'btn', on: { click: () => run({ op: 'up', item: i.id }, 'Moved up.') } },
          'Up',
        ),
        h(
          'button',
          { class: 'btn', on: { click: () => run({ op: 'cancel', item: i.id }, 'Cancelled.') } },
          'Cancel',
        ),
      ),
    );
  return card(
    'Queue',
    mine.length ? `${mine.length} waiting` : 'empty',
    h(
      'div',
      { class: 'sub' },
      input,
      stage,
      h('button', { class: 'btn pri', on: { click: add } }, 'Add to queue'),
    ),
    status,
    mine.length
      ? h('div', { class: 'tbl' }, flow.map(row))
      : note('Nothing queued. Items you add wait in line and never disturb the chat.'),
    mine.length
      ? h(
          'div',
          { class: 'sub' },
          h(
            'button',
            {
              class: 'btn pri',
              on: { click: (e) => copyText(runPrompt, e.currentTarget, 'Run queue') },
            },
            'Run queue',
          ),
          h(
            'span',
            { class: 't-m' },
            'Copies the prompt; the item first in the flow starts, not the first in line.',
          ),
        )
      : null,
  );
}

function weakCard(weak) {
  if (!weak?.length) return null;
  const open = weak.filter((w) => w.status === 'open').length;
  return card(
    'Weak spots',
    `${open} open \u00b7 ${weak.length - open} fixed`,
    h(
      'div',
      { class: 'tbl' },
      weak
        .slice()
        .reverse()
        .map((w) =>
          h(
            'div',
            { class: 'row', style: 'grid-template-columns:44px 56px minmax(0,1fr);min-width:0' },
            h('span', { class: 'pill n' }, w.id),
            h('span', { class: 't-m' }, w.status),
            h('span', { class: 't-m' }, w.fix ? `${w.text} \u2192 ${w.fix}` : w.text),
          ),
        ),
    ),
  );
}

function overview(t, feed) {
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(
        'Progress',
        `${t.plan.pct}`,
        `${t.plan.done} of ${t.plan.total} items` +
          (t.plan.rerun ? ` · ${t.plan.rerun} to re-run` : ''),
      ),
      kpi('Doing', String(t.plan.doing), 'in work now'),
      kpi('To do', String(t.plan.todo), 'open items'),
      kpi(
        'Queued from you',
        String((t.items ?? []).filter((i) => i.from === 'owner' && i.status === 'todo').length),
        'waiting in line',
      ),
      kpi('Waiting for me', String(t.plan.blocked), 'blocked items'),
      kpi('Sessions', String(t.capture.sessions), 'recorded'),
    ),
    recheckBanner(t),
    questionsCard(t),
    queueCard(t),
    card('Squares', 'every item, hover for details', squareGrid(t)),
    ...(designLinks(t)
      ? [card('Design links', 'canvases of the design items', designLinks(t))]
      : []),
    ...(weakCard(feed?.weak) ? [weakCard(feed.weak)] : []),
    card('Stages', 'from start to deploy, always shown', stageStrip(t)),
    card('Progress by section', `${t.plan.done}/${t.plan.total}`, chapters(t)),
    card(
      'Waiting for the owner',
      `${t.blocked.length}`,
      t.blocked.length
        ? h(
            'div',
            { class: 'tbl' },
            t.blocked.map((b) =>
              h(
                'div',
                { class: 'row', style: 'grid-template-columns:120px 1fr' },
                h('span', { class: 't-id' }, b.id),
                needsPill(b.needs),
              ),
            ),
          )
        : note('Nothing waits for the owner.'),
    ),
  ];
}

function plan(t) {
  const parts = [
    ['done', 'k-l'],
    ['doing', 'k-w'],
    ['blocked', 'k-p'],
    ['todo', 'k-c'],
  ];
  const total = Math.max(1, t.plan.total);
  return [
    card(
      'Plan progress',
      `${t.plan.done}/${t.plan.total}`,
      h(
        'div',
        { class: 'tl sm' },
        parts.map(([k, c]) =>
          t.plan[k] ? h('span', { class: `seg ${c}`, style: `flex:${t.plan[k] / total}` }) : null,
        ),
      ),
      h(
        'div',
        { class: 'legend' },
        parts.map(([k]) => h('span', null, `${k} ${t.plan[k]}`)),
      ),
    ),
    t.items.length
      ? card(
          'Items',
          `${t.items.length}`,
          h(
            'div',
            { class: 'tbl' },
            t.items.map((i) =>
              h(
                'div',
                { class: 'row', style: 'grid-template-columns:28px 60px minmax(0,1fr) 80px' },
                h('span', { class: 'chk' + (i.status === 'done' ? ' on' : '') }),
                h('span', { class: 't-id' }, i.id),
                h(
                  'span',
                  { class: 't-m', title: aboutItem(i) },
                  i.text || i.id,
                  h('div', { class: 't-m', style: 'font-size:11px;opacity:.7' }, aboutItem(i)),
                ),
                h(
                  'span',
                  { class: `pill ${{ done: 'l', blocked: 'p', doing: 'w' }[i.status] ?? 'c'}` },
                  i.stale ? 're-run' : i.status,
                ),
              ),
            ),
          ),
        )
      : note('This task is not the active wf task, so only the branch is known.'),
  ];
}

function pauses(t) {
  const c = t.capture;
  if (!c.sessions)
    return [
      card(
        'Pauses & flow',
        null,
        note(
          'No recorded sessions yet. Capture starts with the next Claude session after the recorder hooks are active.',
        ),
      ),
    ];
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi('Sessions', String(c.sessions), 'recorded'),
      kpi('Prompts', String(c.prompts), 'from the owner'),
      kpi('Stops', String(c.stops), 'turn ends'),
      kpi('Without result', String(c.unforced), 'open items left'),
      kpi('Nudges', String(c.nudges), 'prompt right after'),
    ),
    card(
      'Activity',
      c.lastTs ? `last event ${ago(Date.now() - c.lastTs)}` : null,
      h('div', { class: 't-m' }, `${c.tools} tool calls · ${c.compactions} compactions`),
    ),
  ];
}

/** The document open in the viewer (module state so the poll re-render keeps it); text is fetched once per open. */
let openDoc = null;
function openDocument(t, d, rerender) {
  openDoc = { task: t.id, dir: d.dir, name: d.name, text: null, failed: false };
  rerender();
  const q = new URLSearchParams({ task: t.id, dir: d.dir, name: d.name });
  fetch(`/api/doc?${q}`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('doc'))))
    .then((text) => {
      if (openDoc && openDoc.name === d.name) openDoc.text = text;
    })
    .catch(() => {
      if (openDoc && openDoc.name === d.name) openDoc.failed = true;
    })
    .finally(rerender);
}

function docs(t, rerender) {
  if (openDoc && openDoc.task === t.id) {
    const o = openDoc;
    return [
      card(
        o.name,
        o.dir,
        h(
          'button',
          {
            class: 'tab md-back',
            type: 'button',
            on: {
              click: () => {
                openDoc = null;
                rerender();
              },
            },
          },
          '← All documents',
        ),
        o.failed
          ? note('This document could not be read.')
          : o.text === null
            ? note('Loading…')
            : h('div', { class: 'md' }, renderMd(o.text)),
      ),
    ];
  }
  const designs = t.designs ?? [];
  const cards = [];
  if (!t.docs.length)
    cards.push(
      card(
        'Spike → Plan',
        null,
        note('No spike, design, risk or plan documents found for this task.'),
      ),
    );
  else
    cards.push(
      card(
        'Spike → Plan',
        `${t.docs.length} documents`,
        h(
          'div',
          { class: 'tbl' },
          t.docs.map((d) =>
            h(
              'div',
              {
                class: 'row is-link',
                role: 'button',
                tabindex: '0',
                style: 'grid-template-columns:90px minmax(0,1fr) 70px',
                on: {
                  click: () => openDocument(t, d, rerender),
                  keydown: (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openDocument(t, d, rerender);
                    }
                  },
                },
              },
              h('span', { class: 'pill n' }, d.kind),
              h('span', { class: 't-mono' }, d.name),
              h('span', { class: 't-m' }, d.dir),
            ),
          ),
        ),
      ),
    );
  cards.push(
    card(
      'Designs',
      designs.length ? `${designs.length} canvases` : null,
      designs.length
        ? h(
            'div',
            { class: 'tbl' },
            designs.map((d) =>
              h(
                'a',
                {
                  class: 'row is-link',
                  href: `https://claude.ai/artifact/${d.id}`,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: 'grid-template-columns:90px minmax(0,1fr) 70px',
                },
                h('span', { class: 'pill n' }, 'canvas'),
                h('span', { class: 't-mono' }, d.id.slice(0, 8)),
                h('span', { class: 't-m' }, 'open ↗'),
              ),
            ),
          )
        : note('No design canvas is linked in this task\u2019s spec or plan documents.'),
    ),
  );
  return cards;
}

function risks(t) {
  const r = t.risks;
  if (!r.total) return [card('Risks', null, note('No risk register found for this task.'))];
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi('Risks', String(r.total), 'in the register'),
      kpi('High impact', String(r.high), 'need a proof'),
      kpi('Medium', String(r.medium), 'impact'),
      kpi('Low', String(r.low), 'impact'),
    ),
    note('Open versus closed is tracked in the close-out document, not parsed here yet.'),
  ];
}

function rules(snap) {
  return [
    card(
      'Rules & DoD',
      `${snap.rules.length} rule files`,
      h(
        'div',
        { class: 'steps' },
        snap.rules.map((r) => h('span', { class: 'step done' }, r)),
      ),
    ),
  ];
}

function setup(snap) {
  const s = snap.setup ?? {};
  const row = (label, value, ok, how) =>
    h(
      'div',
      { class: 'row', style: 'grid-template-columns:150px minmax(0,1fr) 70px minmax(0,1.4fr)' },
      h('span', null, label),
      h('span', { class: 't-mono' }, value || 'not set'),
      h('span', { class: 'pill ' + (ok ? 'p' : 'w') }, ok ? 'ok' : 'todo'),
      h('span', { class: 't-mono' }, how),
    );
  return [
    card(
      'Setup',
      'read-only: change a value with the command shown',
      h(
        'div',
        { class: 'tbl' },
        row('Project name', s.project, Boolean(s.project), 'devflow.config.json: brand'),
        row('Repository', s.repo, Boolean(s.repo), 'devflow init'),
        row(
          'State branch',
          s.stateBranch,
          Boolean(s.stateBranch),
          'devflow.config.json: publish.branch',
        ),
        row(
          'Pipeline workflows',
          (s.workflows ?? []).join(', '),
          (s.workflows ?? []).length > 0,
          'devflow.config.json: pipeline',
        ),
        row(
          'Linear key',
          s.linearKey ? 'present (hidden)' : '',
          s.linearKey,
          'export LINEAR_API_KEY=... (local only)',
        ),
        row(
          'Widget installed',
          s.widget ? 'yes' : '',
          s.widget,
          'bash devflow/native/install-widget.sh',
        ),
        row('Health check', 'run to verify', true, 'devflow doctor'),
      ),
    ),
    card(
      'Self-check',
      'live, refreshed with the data',
      h(
        'div',
        { class: 'tbl' },
        (s.checks ?? []).map((c) => row(c.label, c.ok ? 'ok' : 'missing', c.ok, c.ok ? '' : c.fix)),
      ),
      h(
        'p',
        { class: 't-m' },
        'One-step install on a new project: node devflow/bin/devflow.mjs init, then bash devflow/native/install-widget.sh.',
      ),
    ),
  ];
}

function runs(t) {
  const c = t.capture;
  const tools = Object.entries(c.byTool).sort((a, b) => b[1] - a[1]);
  if (!tools.length)
    return [
      card(
        'Runs',
        null,
        note(
          'No tool calls recorded yet. They appear once the recorder hooks have run in a session.',
        ),
      ),
    ];
  const max = tools[0][1];
  const hours = Object.entries(c.byHour)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-24);
  const hmax = Math.max(1, ...hours.map((x) => x[1]));
  return [
    h(
      'div',
      { class: 'grid2' },
      card(
        'Tool calls',
        `${c.tools} total`,
        h(
          'div',
          { class: 'tbl' },
          tools
            .slice(0, 12)
            .map(([name, n]) =>
              h(
                'div',
                { class: 'row', style: 'grid-template-columns:130px minmax(0,1fr) 60px' },
                h('span', { class: 't-id' }, name),
                h(
                  'span',
                  { class: 'meter' },
                  h('i', { style: `width:${Math.round((n / max) * 100)}%;background:var(--ind)` }),
                ),
                h('span', { class: 't-m' }, String(n)),
              ),
            ),
        ),
      ),
      card(
        'Activity by hour',
        'last 24 active hours',
        h(
          'div',
          { class: 'hist' },
          hours.map(([hour, n]) =>
            h('i', {
              title: `${hour}:00 · ${n}`,
              style: `height:${Math.max(6, Math.round((n / hmax) * 100))}%;background:var(--lime)`,
            }),
          ),
        ),
        h(
          'div',
          { class: 'hl' },
          h('span', null, hours[0] ? hours[0][0].slice(5, 13).replace('T', ' ') : ''),
          h(
            'span',
            null,
            hours.length ? hours[hours.length - 1][0].slice(5, 13).replace('T', ' ') : '',
          ),
        ),
      ),
    ),
  ];
}

function ci(snap) {
  if (!snap.ci.length)
    return [
      card(
        'CI',
        'main',
        note(
          'No CI data: the GitHub CLI (gh) is not available on this machine or has no access. Install and sign in to gh to see runs here.',
        ),
      ),
    ];
  return [
    card(
      'CI · main',
      `${snap.ci.length} latest runs`,
      h(
        'div',
        { class: 'tbl' },
        snap.ci.map((r) =>
          h(
            'div',
            { class: 'row', style: 'grid-template-columns:minmax(0,1fr) 90px 80px 70px' },
            h('span', { class: 't-m' }, r.name),
            h(
              'span',
              {
                class:
                  'pill ' + (r.status === 'success' ? 'l' : r.status === 'failure' ? 's' : 'c'),
              },
              r.status,
            ),
            h('span', { class: 't-mono' }, r.sha),
            h(
              'span',
              { class: 't-m' },
              r.sec === null ? '' : `${Math.floor(r.sec / 60)}m ${r.sec % 60}s`,
            ),
          ),
        ),
      ),
    ),
  ];
}

function release(snap, t) {
  const waiting = t.source === 'ready';
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi('Unpushed commits', String(snap.release.unpushed), 'on main, waiting for cpd'),
      kpi('Branch', waiting ? 'ready' : 'none', t.branch ?? 'no ready-for-cpd branch'),
      kpi(
        'Deployed to prod',
        snap.release.deployed.includes(t.id) ? 'yes' : 'no',
        'marked by dash-close',
      ),
    ),
    note(
      'Linear status and release notes need the Linear key (wf item B); nothing is pushed or deployed without the owner saying cpd.',
    ),
  ];
}

function linearsync(t) {
  if (!t.linear)
    return [
      card(
        'Linear sync',
        null,
        note(
          'No Linear data yet. It loads within a minute when a Linear key is present on this machine (environment or .claude/settings.local.json).',
        ),
      ),
    ];
  const s = t.linear.syncedSecAgo;
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi('Linear status', t.linear.state, 'as seen now'),
      kpi('Progress comment', s === null ? 'none' : ago(s * 1000), 'last wf sync'),
      kpi('Open in Linear', '↗', 'issue page'),
    ),
    h(
      'p',
      { class: 'empty-note' },
      h(
        'a',
        { href: `https://linear.app/issue/${t.id}`, target: '_blank', rel: 'noreferrer' },
        `Open ${t.id} in Linear`,
      ),
    ),
  ];
}

function quality(snap) {
  if (!snap.jobs.length)
    return [
      card(
        'Quality',
        'latest CI on main',
        note('No gate data: needs the GitHub CLI (gh) on this machine.'),
      ),
    ];
  const bad = snap.jobs.filter((j) => j.status !== 'success' && j.status !== 'skipped').length;
  return [
    card(
      'Quality gates',
      `${snap.jobs.length} jobs · ${bad} not green`,
      h(
        'div',
        { class: 'tbl' },
        snap.jobs.map((j) =>
          h(
            'div',
            { class: 'row', style: 'grid-template-columns:minmax(0,1fr) 100px 80px' },
            h('span', { class: 't-m' }, j.name),
            h(
              'span',
              {
                class:
                  'pill ' + (j.status === 'success' ? 'l' : j.status === 'failure' ? 's' : 'c'),
              },
              j.status,
            ),
            h(
              'span',
              { class: 't-m' },
              j.sec === null ? '' : `${Math.floor(j.sec / 60)}m ${j.sec % 60}s`,
            ),
          ),
        ),
      ),
    ),
  ];
}

const PENDING = {};

const STAGE_PURPOSE = {
  Spike: 'Research: find out what exists and decide the approach.',
  Design: 'Design: real screens approved before code.',
  'Design QA':
    'Design QA: pixel screenshots of the real build vs the designs, looped until an independent verifier says 100%.',
  Risk: 'Risk: where the change can break and how it is detected.',
  Plan: 'Plan: the detailed plan the code follows.',
  Development: 'Build: the actual change.',
  'Development QA':
    'Development QA: the change exercised on the live app with screenshots, looped until an independent verifier says 100%.',
  Tests: 'Tests: proves it works and nothing broke.',
  'Quality gate':
    'Quality gate: every local check (lint, format, types, ratchets, audits, mutation).',
  CI: 'CI: the pipeline must be green.',
  'Deploy test': 'Deploy: to the test environment, then checked.',
  'Deploy prod': 'Deploy: to production after test is green.',
  Legal: 'Legal: consent, policy and data-register changes.',
};

/** What a step is, what is expected and whether it still has to be done. */
const aboutItem = (i) => {
  const purpose = STAGE_PURPOSE[i.stage] ?? '';
  const state =
    i.status === 'done'
      ? i.stale
        ? 'Done earlier, but later work was added: run it again before it counts.'
        : 'Finished.'
      : i.status === 'doing'
        ? 'In progress now.'
        : i.status === 'blocked'
          ? 'Blocked: only the owner can unblock it.'
          : i.status === 'skipped'
            ? 'Skipped; reopened if it is still needed.'
            : 'Not started: part of the plan, so it has to be done (or skipped with a reason) before the task is complete.';
  return `${purpose} ${state}`.trim();
};

/** Design items that carry a canvas link: one row per design with a Copy design link button (owner 29.11: a button, not plain text). */
function designLinks(t) {
  const withLink = t.items
    .filter((i) => i.canvas)
    .map((i) => ({ i, url: /https:\/\/\S+/.exec(i.canvas)?.[0] }))
    .filter((d) => d.url);
  if (!withLink.length) return null;
  return h(
    'div',
    { class: 'tbl' },
    withLink.map(({ i, url }) =>
      h(
        'div',
        { class: 'row', style: 'grid-template-columns:54px minmax(0,1fr) auto;min-width:0' },
        h('span', { class: 'pill n' }, i.id),
        h('span', { class: 't-m' }, String(i.text ?? '').slice(0, 90)),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            on: { click: (e) => copyLink(url, e.currentTarget, 'Copy design link') },
          },
          'Copy design link',
        ),
      ),
    ),
  );
}

const copyLink = (url, btn, label) => {
  navigator.clipboard?.writeText(url).then(() => {
    btn.textContent = 'Copied \u2713';
    setTimeout(() => (btn.textContent = label), 2500);
  });
};

const copyText = (text, btn, label) => {
  navigator.clipboard?.writeText(text).then(() => {
    btn.textContent = 'Copied \u2713 paste in chat';
    setTimeout(() => (btn.textContent = label), 2500);
  });
};

/** Prompts for Claude (the dashboard stays read-only: it never deletes anything itself). */
const branchPrompts = (b) => ({
  explain: `Explain git branch ${b} to me: what it contains compared with main (commits, changed files), why it exists (linked Linear issue / wf task), the status of its tasks, and whether it is merged, deployed or still open. Read-only, change nothing.`,
  why: `Explain why git branch ${b} is still not deleted: is its work merged and deployed (CI, deploy test and prod), is it still ahead of main, is there an open PR or an unfinished wf/Linear item, did the cpd step skip it? Read-only: name the reason and the exact next step, change nothing.`,
  del: `I want to delete git branch ${b}. Do NOT delete anything yet. First check and report: (1) commits not in main, (2) whether its work is merged and deployed (CI and deploy status), (3) open PRs and linked Linear issue, (4) anything unique that would be lost, (5) whether it is safe to delete. Then ask me to confirm explicitly. Only after my yes delete the local and remote branch, never with force.`,
});

function linearModal(id) {
  const body = h('div', { class: 'md' }, 'Loading from Linear\u2026');
  const close = () => overlay.remove();
  const overlay = h(
    'div',
    {
      style:
        'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:50',
      on: { click: (e) => e.target === overlay && close() },
    },
    h(
      'div',
      {
        class: 'card',
        style: 'max-width:760px;width:92%;max-height:80vh;overflow:auto;padding:22px',
      },
      h(
        'div',
        { style: 'display:flex;justify-content:space-between;gap:12px;margin-bottom:12px' },
        h('strong', null, `${id} \u00b7 Linear`),
        h('button', { class: 'btn', on: { click: close } }, 'Close'),
      ),
      body,
    ),
  );
  document.body.append(overlay);
  fetch(`/api/linear?task=${encodeURIComponent(id)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('none'))))
    .then((i) => {
      body.replaceChildren(
        h('h3', null, i.title),
        h('p', { class: 't-m' }, `${i.state}${i.url ? ' \u00b7 ' : ''}`),
        i.url
          ? h('a', { href: i.url, target: '_blank', rel: 'noreferrer' }, 'Open in Linear \u2197')
          : null,
        ...renderMd(i.description || 'No description.'),
      );
    })
    .catch(() =>
      body.replaceChildren(
        'Linear is not reachable: set LINEAR_API_KEY locally (see the Setup tab) and check the issue id.',
      ),
    );
}

/** The next step of a task with the prompt that makes Claude do it (cpd = the word itself). */
export function nextCard(task, feed) {
  const n = feed?.next?.[task];
  if (!n) return null;
  // several steps in progress at once: one card each, every one with its live note
  if (Array.isArray(n.doing) && n.doing.length > 1)
    return h(
      'div',
      null,
      ...n.doing.map((d) =>
        card(
          'In progress',
          d.stage || d.id,
          h('p', null, d.label),
          d.note ? h('p', { class: 't-m' }, d.note) : null,
        ),
      ),
    );
  const tone = { work: 'w', doing: 'w', cpd: 'p', owner: 's', complete: 'c' }[n.kind] ?? 'n';
  return card(
    n.kind === 'doing' ? 'In progress' : n.kind === 'cpd' ? 'Requires action' : 'Next step',
    n.stage || task,
    h('p', null, n.label),
    n.note ? h('p', { class: 't-m' }, n.note) : null,
    h(
      'div',
      { class: 'sub' },
      h('span', { class: `pill ${tone}` }, n.kind),
      // something is already in progress: no button, the card only says what is being done
      n.kind === 'doing'
        ? null
        : h(
            'button',
            {
              class: 'btn pri',
              on: {
                click: (e) =>
                  copyText(
                    String(n.prompt),
                    e.currentTarget,
                    n.kind === 'cpd' ? 'Copy cpd' : 'Copy prompt',
                  ),
              },
            },
            n.kind === 'cpd' ? 'Copy cpd' : 'Copy prompt',
          ),
    ),
  );
}

/** Re-verifying (owner 29.11): steps being proven again, like In progress but with its own colour. */
export function reverifyCard(t) {
  const items = (t.items ?? []).filter((i) => i.reverify);
  if (!items.length) return null;
  const c = card(
    'Re-verifying',
    `${items.length} step${items.length === 1 ? '' : 's'}`,
    h('p', null, items.map((i) => i.id).join(' \u00b7 ')),
    h(
      'p',
      { class: 't-m' },
      `Development, live QA and Design QA are proven again, one after the other${
        items.some((i) => typeof i.reverifyAt === 'number')
          ? ` \u00b7 waiting ${Math.max(0, Math.round((Date.now() - Math.min(...items.filter((i) => typeof i.reverifyAt === 'number').map((i) => i.reverifyAt))) / 60000))} min`
          : ''
      }.`,
    ),
  );
  c.classList.add('rv');
  return c;
}

const nextOfBranch = (name, feed) => {
  const id = Object.keys(feed?.next ?? {}).find((t) =>
    name.toLowerCase().includes(t.toLowerCase()),
  );
  const n = id ? feed.next[id] : null;
  return n
    ? h(
        'div',
        { class: 'sub' },
        h('span', { class: 't-m' }, `Next: ${n.label}`),
        h(
          'button',
          {
            class: 'btn',
            on: {
              click: (e) =>
                copyText(
                  String(n.prompt),
                  e.currentTarget,
                  n.kind === 'cpd' ? 'Copy cpd' : 'Copy next-step prompt',
                ),
            },
          },
          n.kind === 'cpd' ? 'Copy cpd' : 'Copy next-step prompt',
        ),
      )
    : null;
};

const KINDS = [
  ['dev', 'In dev'],
  ['cpd', 'Waiting for cpd'],
  ['old', 'Old'],
];

/** Same cards as the widget's Branches tab: Explain, Switch here, Delete, Why not deleted, Open on GitHub, Copy cpd. */
export function branchesView(feed, snap, kind, selectKind) {
  const list = (feed?.branches ?? []).filter((b) => b.kind === kind);
  const btn = (label, text) =>
    h(
      'button',
      { class: 'btn', on: { click: (e) => copyText(text, e.currentTarget, label) } },
      label,
    );
  return [
    h('div', { class: 'hd' }, h('h1', null, 'Branches')),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      KINDS.map(([id, label]) =>
        h(
          'button',
          {
            class: 'tab' + (id === kind ? ' on' : ''),
            role: 'tab',
            'aria-selected': id === kind,
            on: { click: () => selectKind(id) },
          },
          `${label} (${(feed?.branches ?? []).filter((b) => b.kind === id).length})`,
        ),
      ),
    ),
    kind === 'cpd' ? cpdBox() : null,
    ...(list.length === 0
      ? [note('No branches here.')]
      : list.map((b) =>
          card(
            b.name,
            `${b.ahead ?? 0} ahead of main${b.date ? ' \u00b7 ' + String(b.date).slice(0, 10) : ''}`,
            b.summary ? h('p', { class: 'summary' }, b.summary) : null,
            b.subject ? h('p', null, b.subject) : null,
            nextOfBranch(b.name, feed),
            h(
              'div',
              { class: 'sub' },
              btn('Explain', branchPrompts(b.name).explain),
              btn(
                'Switch here',
                `Switch this chat to git branch ${b.name} and its wf task: run the wf switch for the task in the branch name, check out the branch without discarding local changes, then show wf status.`,
              ),
              btn('Why not deleted?', branchPrompts(b.name).why),
              btn('Delete\u2026', branchPrompts(b.name).del),
              snap?.repo
                ? h(
                    'a',
                    {
                      class: 'btn',
                      href: `https://github.com/${snap.repo}/tree/${b.name}`,
                      target: '_blank',
                      rel: 'noreferrer',
                    },
                    'Open on GitHub \u2197',
                  )
                : null,
              kind === 'cpd' ? btn('Copy "cpd"', 'cpd') : null,
            ),
          ),
        )),
  ];
}

const PIPE = { ok: 'c', fail: 's', run: 'w' };
export function pipelineView(feed) {
  const rows = feed?.pipeline ?? [];
  return [
    h('div', { class: 'hd' }, h('h1', null, 'Pipeline')),
    ...(rows.length === 0
      ? [note('No pipeline data yet.')]
      : rows.map((r) =>
          card(
            r.stage,
            r.detail ?? '',
            h(
              'div',
              { class: 'sub' },
              h('span', { class: 'pill ' + (PIPE[r.state] ?? 'n') }, r.state),
              typeof r.url === 'string' && r.url.startsWith('https://')
                ? h('a', { href: r.url, target: '_blank', rel: 'noreferrer' }, 'Open run \u2197')
                : null,
            ),
          ),
        )),
  ];
}

/** Red banner on every page when the newest CI run failed (as in the widget). */
export function ciBanner(feed) {
  const bad = (feed?.pipeline ?? []).find((r) => r.state === 'fail');
  return bad
    ? h(
        'div',
        {
          class: 'card',
          role: 'alert',
          style:
            'padding:14px 18px;border-color:#e5534b;display:flex;gap:12px;align-items:center;flex-wrap:wrap',
        },
        h('span', { class: 'pill s' }, 'CI FAILED'),
        `${bad.stage} failed \u00b7 ${bad.detail ?? ''} `,
        typeof bad.url === 'string' && bad.url.startsWith('https://')
          ? h('a', { href: bad.url, target: '_blank', rel: 'noreferrer' }, 'Open run \u2197')
          : null,
      )
    : null;
}

/** "Prompts to copy" from the widget (unblock a step, etc.). */
export function promptsCard(feed) {
  const ps = feed?.prompts ?? [];
  return ps.length
    ? card(
        'Prompts to copy',
        'paste into the chat',
        h(
          'div',
          { class: 'chips' },
          ps.map((p) =>
            h(
              'button',
              {
                class: 'btn',
                on: { click: (e) => copyText(String(p.text), e.currentTarget, String(p.label)) },
              },
              String(p.label),
            ),
          ),
        ),
      )
    : null;
}

/** Everything that waits on the owner, in one list: blocked steps (all tasks), cpd branches, prompts to copy. */
export function waitingView(snap, feed) {
  const blocked = (snap?.tasks ?? []).flatMap((t) =>
    t.items.filter((i) => i.status === 'blocked').map((i) => ({ task: t.id, ...i })),
  );
  const cpd = (feed?.branches ?? []).filter((b) => b.kind === 'cpd');
  const promptFor = (task, id) =>
    (feed?.prompts ?? []).find((p) => String(p.text).includes(task) && String(p.text).includes(id));
  return [
    h('div', { class: 'hd' }, h('h1', null, 'Waiting on me')),
    cpd.length ? cpdBox() : null,
    blocked.length + cpd.length === 0 ? note('Nothing is waiting on you.') : null,
    ...blocked.map((i) =>
      card(
        `${i.task} \u00b7 ${i.id}`,
        i.why || 'blocked',
        h('p', null, i.text),
        promptFor(i.task, i.id)
          ? h(
              'button',
              {
                class: 'btn',
                on: {
                  click: (e) =>
                    copyText(String(promptFor(i.task, i.id).text), e.currentTarget, 'Copy prompt'),
                },
              },
              'Copy prompt',
            )
          : null,
      ),
    ),
    ...cpd.map((b) =>
      card(
        b.name,
        'ready for cpd',
        b.subject ? h('p', null, b.subject) : null,
        h(
          'button',
          {
            class: 'btn pri',
            on: { click: (e) => copyText('cpd', e.currentTarget, 'Copy "cpd"') },
          },
          'Copy "cpd"',
        ),
      ),
    ),
  ];
}

const hhmm = (ts) => new Date(ts).toTimeString().slice(0, 5);
const mins = (m) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`);

/** Run summary + what changed (from the journal: ids, kinds and times only). */
export function activityView(feed) {
  const i = feed?.insights;
  if (!i)
    return [h('div', { class: 'hd' }, h('h1', null, 'Activity')), note('No activity data yet.')];
  const s = i.session;
  return [
    h('div', { class: 'hd' }, h('h1', null, 'Activity')),
    h(
      'div',
      { class: 'kpis' },
      kpi('Added (24 h)', s.added, 'steps'),
      kpi('Closed', s.done, `avg ${mins(s.avgMin)} each`),
      kpi('Skipped', s.skipped, ''),
      kpi('Blocked', s.blocked, ''),
    ),
    card(
      'Slowest steps',
      'start of work to done',
      ...(s.slowest.length
        ? s.slowest.map((x) => h('p', null, `${x.item} \u00b7 ${mins(x.min)} \u00b7 ${x.text}`))
        : [note('Nothing closed yet.')]),
    ),
    card(
      'What changed',
      `last ${i.changes.length} events`,
      ...i.changes.map((c) =>
        h('p', { class: 't-m' }, `${hhmm(c.ts)} \u00b7 ${c.type} ${c.item} ${c.text}`),
      ),
    ),
  ];
}

/** Banners that belong on every page: CI failed, work stalled. */
export function alerts(feed) {
  const i = feed?.insights;
  const stall =
    i?.stalled && i.lastMoveAt
      ? h(
          'div',
          {
            class: 'card',
            role: 'alert',
            style:
              'padding:14px 18px;border-color:#e0a030;display:flex;gap:12px;align-items:center',
          },
          h('span', { class: 'pill p' }, 'STALLED'),
          `No progress for ${mins(Math.round((Date.now() - i.lastMoveAt) / 60000))} while work is open (limit ${i.stallMinutes} min).`,
        )
      : null;
  // the watchdog publishes its heartbeat every minute; over 2 min of silence = it is down (the widget says the same)
  const wd = feed?.watchdog;
  const wdMin = wd?.ts && !wd.finished ? Math.round((Date.now() - wd.ts) / 60000) : 0;
  const wdOk =
    wdMin > 0 || wd?.ts
      ? h(
          'div',
          { class: 't-m', style: 'font-size:12px;padding:0 4px' },
          wdMin > 2 ? '' : `watchdog ok \u00b7 heartbeat ${mins(Math.max(0, wdMin))} ago`,
        )
      : null;
  const wdDown =
    wdMin > 2
      ? h(
          'div',
          {
            class: 'card',
            role: 'alert',
            style:
              'padding:14px 18px;border-color:#e5534b;display:flex;gap:12px;align-items:center',
          },
          h('span', { class: 'pill p' }, 'WATCHDOG DOWN'),
          `No heartbeat for ${mins(wdMin)}. Any wf command revives it; the session wake-up chain does it within 10 minutes.`,
        )
      : wdOk;
  return [ciBanner(feed), wdDown, stall];
}

export function taskView(t, tab, selectTab, snap, feed) {
  const body =
    tab === 'overview'
      ? overview(t, feed)
      : tab === 'plan'
        ? plan(t)
        : tab === 'pauses'
          ? pauses(t)
          : tab === 'docs'
            ? docs(t, () => selectTab('docs'))
            : tab === 'runs'
              ? runs(t)
              : tab === 'quality'
                ? quality(snap)
                : tab === 'linearsync'
                  ? linearsync(t)
                  : tab === 'ci'
                    ? ci(snap)
                    : tab === 'release'
                      ? release(snap, t)
                      : tab === 'risks'
                        ? risks(t)
                        : tab === 'setup'
                          ? setup(snap)
                          : tab === 'rules'
                            ? rules(snap)
                            : [card(PENDING[tab][0], 'not collected yet', note(PENDING[tab][1]))];
  return [
    h(
      'div',
      { class: 'hd' },
      h(
        'div',
        null,
        h('h1', null, t.id),
        t.title ? h('p', { class: 't-m' }, t.title) : null,
        t.summary ? h('p', { class: 'summary' }, t.summary) : null,
        h(
          'div',
          { class: 'sub' },
          h(
            'span',
            { class: 'pill ' + (t.source === 'ready' ? 'p' : 'w') },
            t.source === 'ready' ? 'waiting for cpd' : 'in work',
          ),
          t.branch
            ? snap.repo
              ? h(
                  'a',
                  {
                    class: 't-mono',
                    href: `https://github.com/${snap.repo}/tree/${t.branch}`,
                    target: '_blank',
                    rel: 'noreferrer',
                  },
                  `${t.branch} \u2197`,
                )
              : h('span', { class: 't-mono' }, t.branch)
            : null,
          h('button', { class: 'btn', on: { click: () => linearModal(t.id) } }, 'Load from Linear'),
          ...(t.branch
            ? [
                ['Explain', 'explain'],
                ['Why not deleted?', 'why'],
                ['Delete\u2026', 'del'],
              ].map(([label, key]) =>
                h(
                  'button',
                  {
                    class: 'btn',
                    on: {
                      click: (e) => copyText(branchPrompts(t.branch)[key], e.currentTarget, label),
                    },
                  },
                  label,
                ),
              )
            : []),
        ),
      ),
    ),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      TABS.map(([id, label]) =>
        h(
          'button',
          {
            class: 'tab' + (id === tab ? ' on' : ''),
            role: 'tab',
            'aria-selected': id === tab,
            on: { click: () => selectTab(id) },
          },
          label,
        ),
      ),
    ),
    tab === 'overview' ? nextCard(t.id, feed) : null,
    tab === 'overview' ? reverifyCard(t) : null,
    ...body,
  ];
}
