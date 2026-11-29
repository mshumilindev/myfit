/**
 * Design gate (owner 29.11, hard): a new design on the canvas is started or changed only through a wf Design item that is `doing`.
 * `wf doing` already refuses a Design item while Development, Development QA or Design QA work is open (gateOrder), so a design
 * made outside wf (straight through the Artifact tool) is the loophole this closes. Pure: tool call + wf state -> verdict.
 */
import { guessStage, stageBaseOf } from './wf-core.mjs';

const DESIGN_TYPE_ID = 'QKN21svewxgyPb6SYRqWnd';

/** True when the Artifact call creates or edits a design canvas (type_url of the Design type, or canvas files). */
export function isDesignCall(tool, input = {}) {
  if (tool !== 'Artifact') return false;
  const action = input.action ?? 'publish';
  if (action !== 'publish') return false;
  if (String(input.type_url ?? '').includes(DESIGN_TYPE_ID)) return true;
  const names = [
    input.file_path,
    ...(Array.isArray(input.files) ? input.files : Object.keys(input.files ?? {})),
  ]
    .filter((n) => typeof n === 'string')
    .join('\n');
  return /\.dc\.html|project\/canvas\.json/.test(names);
}

export function designGate({ tool, input, state }) {
  if (!isDesignCall(tool, input)) return { block: false };
  if (!state || !Array.isArray(state.items)) return { block: false };
  const doing = state.items.find(
    (i) => i.status === 'doing' && stageBaseOf(guessStage(i)) === 'Design' && i.qaKind !== 'design',
  );
  if (doing) return { block: false };
  return {
    block: true,
    reason:
      'wf: a design is made only through a wf Design item in progress. Add it (wf add <id> --text ...), then `wf doing <id>`: wf refuses that while Development, Development QA or Design QA is open (technical debt first). Finish and QA those, then design.',
  };
}
