/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf modules */
/** Owner 30.11: owner rules are enforced by scripts (wf-enforce.mjs), each with a rule id. */
import { describe, expect, it } from 'vitest';
import {
  englishOnly,
  evidenceRule,
  singleDoing,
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
