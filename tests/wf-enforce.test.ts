/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf modules */
/** Owner 30.11: owner rules are enforced by scripts (wf-enforce.mjs), each with a rule id. */
import { describe, expect, it } from 'vitest';
import {
  englishOnly,
  evidenceRule,
  singleDoing,
  ownerFirst,
  toolRule,
  CPD_TTL_MS,
} from '../devflow/core/wf-enforce.mjs';

describe('E1 english-only', () => {
  it('rejects Cyrillic text, reason and note; accepts English', () => {
    expect(englishOnly({ text: 'Owner request: тест' })).toMatch(/E1/);
    expect(englishOnly({ reason: 'чекає' })).toMatch(/E1/);
    expect(englishOnly({ note: 'ok', text: 'Fine' })).toBeNull();
  });
});

describe('E2/E3 evidence for Spike and Risk', () => {
  const spike: any = { id: 'x.1', text: 'Spike: research', stage: 'Spike' };
  const risk: any = { id: 'x.2', text: 'Risk assessment', stage: 'Risk' };
  it('spike needs interaction + role table', () => {
    expect(evidenceRule(spike, { type: 'done', evidence: 'doc written' })).toMatch(/E2/);
    expect(
      evidenceRule(spike, { type: 'done', evidence: 'interaction section + role table in doc' }),
    ).toBeNull();
  });
  it('risk needs register + regression baseline', () => {
    expect(evidenceRule(risk, { type: 'done', evidence: 'done' })).toMatch(/E3/);
    expect(
      evidenceRule(risk, {
        type: 'done',
        evidence: 'risk register 5 rows, regression baseline green',
      }),
    ).toBeNull();
  });
  it('E8: UI work needs canvas boards + pixel comparison + PASS', () => {
    const ui: any = { id: 'x.dev', text: 'Build the widget Bento layout', stage: 'Development' };
    expect(evidenceRule(ui, { type: 'done', evidence: 'commit abc, looks fine' })).toMatch(/E8/);
    expect(
      evidenceRule(ui, {
        type: 'done',
        evidence: 'built from boards Bento11-16; pixel-perfect compare vs canvas: PASS',
      }),
    ).toBeNull();
    expect(
      evidenceRule({ id: 'x.9', text: 'Fix lint', stage: 'Development' } as any, {
        type: 'done',
        evidence: 'lint green',
      }),
    ).toBeNull();
  });
  it('owner requests are exempt', () => {
    expect(
      evidenceRule({ id: 'R.5', stage: 'Spike', text: 'Spike x' } as any, {
        type: 'done',
        evidence: 'commit abc1234',
      }),
    ).toBeNull();
  });
});

describe('E4 state files and E5 cpd window', () => {
  it('blocks writes to the wf state, allows reads', () => {
    expect(toolRule({ tool: 'Edit', input: { file_path: '/x/.claude/state/wf.json' } })).toMatch(
      /E4/,
    );
    expect(
      toolRule({ tool: 'Bash', input: { command: "sed -i 's/a/b/' .claude/state/wf.json" } }),
    ).toMatch(/E4/);
    expect(
      toolRule({
        tool: 'Bash',
        input: { command: 'node -e "JSON.parse(fs.readFileSync(\'.claude/state/wf.json\'))"' },
      }),
    ).toBeNull();
    expect(toolRule({ tool: 'Bash', input: { command: 'node scripts/wf.mjs status' } })).toBeNull();
  });
  it('push/deploy only inside the cpd window', () => {
    const c = { tool: 'Bash', input: { command: 'git push origin main' } };
    expect(toolRule({ ...c, cpdAt: 0 })).toMatch(/E5/);
    expect(toolRule({ ...c, cpdAt: 1000, now: 1000 + CPD_TTL_MS - 1 })).toBeNull();
    expect(toolRule({ ...c, cpdAt: 1000, now: 1000 + CPD_TTL_MS + 1 })).toMatch(/E5/);
    expect(
      toolRule({ tool: 'Bash', input: { command: 'firebase deploy --only hosting' } }),
    ).toMatch(/E5/);
    expect(toolRule({ tool: 'Bash', input: { command: 'git commit -m x' } })).toBeNull();
  });
});

describe('E6 one doing', () => {
  const st: any = {
    items: [
      { id: 'a', status: 'doing' },
      { id: 'b', status: 'todo' },
    ],
  };
  it('blocks a second doing, allows the same item', () => {
    expect(singleDoing(st, { type: 'doing', item: 'b' })).toMatch(/E6/);
    expect(singleDoing(st, { type: 'doing', item: 'a' })).toBeNull();
    expect(singleDoing(st, { type: 'done', item: 'b' })).toBeNull();
  });
});

describe('E4 seal and E5 transcript work without Claude hooks', () => {
  it('a hand-edited wf.json is refused by the wf CLI itself', async () => {
    const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../scripts/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wfseal-'));
    run(['start', 'T1', 'seal test'], { dir });
    run(['add', 'a.1', '--text', 'first'], { dir });
    const f = join(dir, 'wf.json');
    writeFileSync(f, readFileSync(f, 'utf8').replace('first', 'hacked'));
    const r = run(['add', 'a.2', '--text', 'second'], { dir });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/E4 state/);
  });
  it('finds the owner word cpd in a session transcript, ignores tool results and reminders', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { cpdFromTranscript } = await import('../devflow/core/wf-cpd.mjs');
    const root = mkdtempSync(join(tmpdir(), 'tr-'));
    mkdirSync(join(root, 'p'));
    const line = (o: object) => JSON.stringify(o);
    writeFileSync(
      join(root, 'p', 's.jsonl'),
      [
        line({ type: 'user', timestamp: '2026-11-30T01:00:00Z', message: { content: 'cpd' } }),
        line({
          type: 'user',
          timestamp: '2026-11-30T02:00:00Z',
          toolUseResult: {},
          message: { content: [{ type: 'text', text: 'cpd' }] },
        }),
        line({
          type: 'user',
          timestamp: '2026-11-30T03:00:00Z',
          message: { content: '<system-reminder>cpd</system-reminder> hello' },
        }),
      ].join('\n'),
    );
    expect(cpdFromTranscript(root)).toBe(Date.parse('2026-11-30T01:00:00Z'));
    const { isCpdCommand } = await import('../devflow/core/wf-cpd.mjs');
    expect(isCpdCommand('cpd')).toBe(true);
    expect(isCpdCommand('так, затверджую. cpd')).toBe(true);
    expect(isCpdCommand('do the next step and skip anything blocked on cpd and name it')).toBe(
      false,
    );
  });
});

describe('E7 owner request first', () => {
  const st: any = {
    items: [
      { id: 'R.9', status: 'todo' },
      { id: 'x.1', status: 'todo' },
      { id: 'qa.R.8', qaOf: 'R.8', status: 'todo' },
    ],
  };
  it('blocks other work while an owner request is To do', () => {
    expect(ownerFirst(st, { type: 'doing', item: 'x.1' })).toMatch(/E7/);
    expect(ownerFirst(st, { type: 'doing', item: 'R.9' })).toBeNull();
    expect(ownerFirst(st, { type: 'doing', item: 'qa.R.8' })).toBeNull();
    expect(
      ownerFirst({ items: [{ id: 'x.1', status: 'todo' }] } as any, { type: 'doing', item: 'x.1' }),
    ).toBeNull();
  });
});

describe('E5 git gate never blocks publishing the wf state branch', () => {
  const gate = async (cmd: string, extra: string[] = []) => {
    const { spawnSync } = await import('node:child_process');
    return spawnSync('node', ['devflow/bin/wf-pre-push-gate.mjs', ...extra], {
      env: {
        ...process.env,
        CLAUDECODE: '1',
        WF_PUSH_CMD: cmd,
        WF_STATE_DIR: '/nonexistent',
        WF_TRANSCRIPT_ROOT: '/nonexistent',
      },
      encoding: 'utf8',
    }).status;
  };
  it('lets a wf-state push through, blocks everything else in a Claude session', async () => {
    expect(await gate('git push --quiet origin abc123:refs/heads/wf-state')).toBe(0);
    expect(await gate('git push --quiet origin abc123:refs/heads/wf-state', ['--state-only'])).toBe(
      0,
    );
    expect(await gate('git push origin main')).toBe(1);
    expect(await gate('git push origin main wf-state:refs/heads/wf-state')).toBe(1);
    expect(await gate('')).toBe(1);
  });
});

describe('E4/E5 shell parsing (verifier fixes)', () => {
  it('isGatedPush: wf-state pushes and quoted text pass, others are gated', async () => {
    const { isGatedPush } = await import('../devflow/core/wf-enforce.mjs');
    expect(isGatedPush('git push origin HEAD:refs/heads/wf-state')).toBe(false);
    expect(isGatedPush('git commit -m "do not git push yet"')).toBe(false);
    expect(isGatedPush('git -C . push origin main')).toBe(true);
    expect(isGatedPush('git push')).toBe(true);
    expect(isGatedPush('firebase deploy --only hosting')).toBe(true);
  });
  it('stateWrite: only real writes to state files', async () => {
    const { stateWrite } = await import('../devflow/core/wf-enforce.mjs');
    expect(stateWrite('cp .claude/state/wf.json /tmp/x')).toBe(false);
    expect(stateWrite('cat .claude/state/wf.json | head')).toBe(false);
    expect(stateWrite("sed -i 's/a/b/' .claude/state/wf.json")).toBe(true);
    expect(stateWrite('echo x > .claude/state/wf.json')).toBe(true);
    expect(stateWrite('node scripts/wf.mjs status')).toBe(false);
  });
  it('MultiEdit on wf.json is blocked', async () => {
    const { toolRule } = await import('../devflow/core/wf-enforce.mjs');
    expect(
      toolRule({ tool: 'MultiEdit', input: { file_path: '/x/.claude/state/wf.json' } }),
    ).toBeTruthy();
  });
});

describe('E4/E5 bypass regressions (independent verifier 30.11)', () => {
  it('gates widened, chained and wrapped pushes', async () => {
    const { isGatedPush } = await import('../devflow/core/wf-enforce.mjs');
    for (const c of [
      'git push origin wf-state --all',
      'git push origin wf-state && git push origin main',
      'sh -c "git push origin main"',
      '/usr/bin/git push',
      'gh workflow run d.yml',
      'git tag v1',
    ])
      expect(isGatedPush(c), c).toBe(true);
  });
  it('blocks scripted and indirect writes to wf state', async () => {
    const { stateWrite } = await import('../devflow/core/wf-enforce.mjs');
    for (const c of [
      "python3 -c \"open('.claude/state/wf.json','w')\"",
      'f=.claude/state/wf.json; echo x > $f',
      'git checkout HEAD -- .claude/state/wf.json',
      'rm -rf .claude/state',
    ])
      expect(stateWrite(c), c).toBe(true);
  });
});
