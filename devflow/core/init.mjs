/**
 * `devflow init`: set a project up without surprises. `planInit` only looks (and returns what it would do);
 * `applyInit` writes, and only ever creates a missing file or appends missing lines. Nothing is overwritten.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** `owner/repo` from an origin URL (https or ssh), or '' when it cannot be read. */
export function repoFromRemote(url) {
  const m = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(String(url ?? '').trim());
  return m ? m[1] : '';
}

/** `defaults` carries every project-specific default (paths, patterns); this module stays host-agnostic. */
export function planInit({ root, exec, defaults }) {
  const actions = [];
  const remote = exec('git', ['-C', root, 'remote', 'get-url', 'origin']);
  const repo = (remote.ok && repoFromRemote(remote.out)) || 'owner/repo';
  const brand =
    basename(root)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'PROJECT';

  const cfgPath = join(root, 'devflow', 'devflow.config.json');
  const config = { ...defaults, brand, repo };
  actions.push(
    existsSync(cfgPath)
      ? { path: cfgPath, kind: 'skip', note: 'config already exists' }
      : {
          path: cfgPath,
          kind: 'create',
          content: `${JSON.stringify(config, null, 2)}\n`,
          note: `repo ${repo}, brand ${brand}`,
        },
  );

  const shim = join(root, config.wfCli);
  actions.push(
    existsSync(shim)
      ? { path: shim, kind: 'skip', note: 'wf command already exists' }
      : {
          path: shim,
          kind: 'create',
          content: "import '../devflow/bin/wf.mjs';\n",
          note: 'wf command shim',
        },
  );

  const giPath = join(root, '.gitignore');
  const have = existsSync(giPath)
    ? readFileSync(giPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
    : [];
  const want = [`${config.stateDir}/`, `${dirname(config.mirrorDir)}/`].filter(
    (l) => !have.includes(l),
  );
  actions.push(
    want.length
      ? {
          path: giPath,
          kind: 'append',
          content: `${want.join('\n')}\n`,
          note: `ignore ${want.join(', ')}`,
        }
      : { path: giPath, kind: 'skip', note: 'already ignored' },
  );
  return actions;
}

export function applyInit(actions) {
  const done = [];
  for (const a of actions) {
    if (a.kind === 'create' && !existsSync(a.path)) {
      mkdirSync(dirname(a.path), { recursive: true });
      writeFileSync(a.path, a.content);
      done.push(a);
    } else if (a.kind === 'append') {
      const prev = existsSync(a.path) ? readFileSync(a.path, 'utf8') : '';
      writeFileSync(a.path, `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${a.content}`);
      done.push(a);
    }
  }
  return done;
}
