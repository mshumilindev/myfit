/**
 * `devflow doctor`: one pass over everything the plugin depends on. Each check says what is wrong and the fix,
 * so a failure never needs detective work. Pure: the shell, filesystem and platform are injected.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const OK = 'ok';
const WARN = 'warn';
const FAIL = 'fail';

export function runChecks({
  root,
  exec,
  platform = process.platform,
  home = '',
  nodeVersion = process.versions.node,
  env = process.env,
}) {
  const out = [];
  const add = (name, level, detail, fix = '') => out.push({ name, level, detail, fix });
  const git = (...a) => exec('git', ['-C', root, ...a]);

  const cfgPath = join(root, 'devflow', 'devflow.config.json');
  let cfg = null;
  if (!existsSync(cfgPath)) {
    add('config', FAIL, `missing ${cfgPath}`, 'run `devflow init` in the project root');
  } else {
    try {
      cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
      const missing = ['repo', 'taskPattern', 'stateDir', 'wfCli'].filter((k) => !cfg[k]);
      if (missing.length)
        add(
          'config',
          FAIL,
          `missing keys: ${missing.join(', ')}`,
          `add ${missing.join(', ')} to devflow.config.json`,
        );
      else if (/owner\/repo|^PROJECT$/.test(`${cfg.repo} ${cfg.brand}`))
        add(
          'config',
          WARN,
          'placeholder repo or brand still set',
          'edit repo and brand in devflow.config.json',
        );
      else add('config', OK, `${cfg.brand ?? ''} ${cfg.repo}`.trim());
    } catch (e) {
      add(
        'config',
        FAIL,
        `invalid JSON: ${e.message}`,
        'fix the JSON syntax in devflow.config.json',
      );
    }
  }

  const major = Number(String(nodeVersion).split('.')[0]);
  add(
    'node',
    major >= 20 ? OK : FAIL,
    `v${nodeVersion}`,
    major >= 20 ? '' : 'install Node.js 20 or newer',
  );

  const inGit = git('rev-parse', '--git-dir').ok;
  if (!inGit) add('git', FAIL, 'not a git repository', 'run inside the project checkout');
  else {
    const remote = git('remote', 'get-url', 'origin');
    if (!remote.ok) add('git remote', FAIL, 'no origin remote', 'git remote add origin <url>');
    else if (cfg?.repo && !remote.out.includes(cfg.repo))
      add(
        'git remote',
        WARN,
        `origin is ${remote.out}, config says ${cfg.repo}`,
        'align repo in devflow.config.json with origin',
      );
    else add('git remote', OK, remote.out);
  }

  if (cfg?.wfCli)
    add(
      'wf cli',
      existsSync(join(root, cfg.wfCli)) ? OK : FAIL,
      cfg.wfCli,
      existsSync(join(root, cfg.wfCli)) ? '' : `create ${cfg.wfCli} (devflow init)`,
    );

  const token = Boolean(env.GH_TOKEN || env.GITHUB_TOKEN);
  const gh = exec('gh', ['auth', 'status']);
  gh.ok = gh.ok || token;
  add(
    'github auth',
    gh.ok ? OK : WARN,
    gh.ok
      ? token
        ? 'token from the environment'
        : 'gh is signed in'
      : 'gh not signed in (pipeline and live branches need it)',
    gh.ok ? '' : 'run `gh auth login`',
  );

  if (inGit && cfg?.publish?.branch) {
    const ls = git('ls-remote', '--heads', 'origin', cfg.publish.branch);
    add(
      'state branch',
      ls.ok && ls.out ? OK : WARN,
      ls.out ? `${cfg.publish.branch} exists on origin` : `${cfg.publish.branch} not on origin yet`,
      ls.out ? '' : 'run `wf status` once; the first publish creates it',
    );
    const err = git('show', `origin/${cfg.publish.branch}:widget/BUILD-ERROR.txt`);
    if (err.ok && err.out)
      add(
        'widget build',
        FAIL,
        err.out.split('\n').slice(0, 3).join(' | '),
        'fix the compile error above and publish again',
      );
  }

  if (inGit) {
    const cur = git('rev-parse', '--abbrev-ref', 'HEAD').out;
    const ahead = Number(git('rev-list', '--count', '@{u}..HEAD').out || 0);
    if (/^(main|master)$/.test(cur) && ahead > 0)
      add(
        'branch',
        WARN,
        `${ahead} unpushed commits directly on ${cur}`,
        'run `wf start <TASK>` so the work gets its own branch',
      );
    else add('branch', OK, cur);
  }

  if (platform === 'darwin') {
    const sw = exec('xcrun', ['--find', 'swiftc']);
    add(
      'swiftc',
      sw.ok ? OK : FAIL,
      sw.ok ? sw.out : 'Xcode command line tools missing (the widget cannot be built)',
      sw.ok ? '' : 'run `xcode-select --install`',
    );
    const pd = join(home, '.devflow', 'project-dir');
    if (!existsSync(pd))
      add(
        'widget project folder',
        WARN,
        `${pd} missing`,
        'run the widget installer from the project (it records the folder)',
      );
    else {
      const dir = readFileSync(pd, 'utf8').trim();
      add(
        'widget project folder',
        existsSync(join(dir, 'devflow', 'devflow.config.json')) ? OK : WARN,
        dir,
        existsSync(join(dir, 'devflow', 'devflow.config.json')) ? '' : `echo ${root} > ${pd}`,
      );
    }
    add(
      'widget installed',
      existsSync(join(home, '.devflow', 'widget')) ? OK : WARN,
      join(home, '.devflow', 'widget'),
      'run devflow/native/install-widget.sh',
    );
  }
  return out;
}

export function render(results) {
  const mark = { ok: '✓', warn: '!', fail: '✗' };
  const lines = results.map(
    (r) => `${mark[r.level]} ${r.name}: ${r.detail}${r.fix ? `\n    fix: ${r.fix}` : ''}`,
  );
  const bad = results.filter((r) => r.level === FAIL).length;
  const warn = results.filter((r) => r.level === WARN).length;
  lines.push(
    '',
    bad
      ? `${bad} problem(s), ${warn} warning(s)`
      : warn
        ? `no problems, ${warn} warning(s)`
        : 'all good',
  );
  return lines.join('\n');
}
