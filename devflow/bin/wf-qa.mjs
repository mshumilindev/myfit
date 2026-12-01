#!/usr/bin/env node
// Widget QA helper (owner R.222): builds the command line for the widget's ~/.devflow/cmd channel.
// The collapsed strip is expanded first ("expand"), any mode/tab/view is reachable, and the collapsed
// view is restored at the end ("off"), so a check never leaves the widget open.
//   node devflow/bin/wf-qa.mjs full [tab]      expand, Full view, tab N (default 0), shot, off
//   node devflow/bin/wf-qa.mjs bento [tab]     same in Bento view
//   node devflow/bin/wf-qa.mjs sweep           expand, one picture per mode x tab (shots/sweep/*), off
//   node devflow/bin/wf-qa.mjs raw "<cmds>"    expand, your commands, off
// Prints the line; with --out <file> writes it there (commit that file to ~/.devflow/cmd on the Mac).
export function buildCmd(kind, arg) {
  const tabN = Number.isInteger(Number(arg)) && arg !== undefined && arg !== '' ? Number(arg) : 0;
  if (!Number.isInteger(tabN) || tabN < 0 || tabN > 6) throw new Error('tab must be 0..6');
  const open = 'expand';
  const close = 'off';
  switch (kind) {
    case 'full':
    case 'bento':
      return [open, `mode ${kind}`, `tab ${tabN}`, 'scroll 0', 'shot', close].join('; ');
    case 'sweep':
      return [open, 'sweep', 'shot', close].join('; ');
    case 'raw': {
      const body = String(arg ?? '').trim();
      if (!body) throw new Error('raw needs commands');
      const parts = body
        .split(';')
        .map((x) => x.trim())
        .filter(Boolean)
        .filter((x) => x !== 'off' && x !== 'expand');
      return [open, ...parts, close].join('; ');
    }
    default:
      throw new Error('usage: wf-qa.mjs full|bento [tab] | sweep | raw "<cmds>" [--out file]');
  }
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const oi = args.indexOf('--out');
  const out = oi >= 0 ? args.splice(oi, 2)[1] : null;
  try {
    const line = buildCmd(args[0], args[1]);
    if (out) (await import('node:fs')).writeFileSync(out, line + '\n');
    console.log(line);
  } catch (e) {
    console.error(String(e.message));
    process.exit(2);
  }
}
