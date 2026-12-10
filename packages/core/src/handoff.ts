import type { NodeFacts, NodeHandoff, PublishedInput, SavedTaskFiles } from './types.js';

/** Snapshot the declarations and the revisions actually supplied to this attempt.
 * A missing saved delivery means no observed delivery, not an empty successful check.
 * No test/verifier claim can enter this record through an agent's output.
 */
export function freezeNodeHandoff(
  node: Pick<NodeFacts, 'files' | 'deliverables' | 'acceptance'>,
  consumedInputs: readonly PublishedInput[],
  observed: { publishedCommit?: string | undefined; delivery?: SavedTaskFiles | undefined } = {},
): NodeHandoff {
  return {
    version: 1,
    declared: {
      writeFiles: [...node.files],
      deliverables: (node.deliverables ?? []).map((item) => ({ ...item })),
      acceptance: [...(node.acceptance ?? [])],
    },
    consumedInputs: consumedInputs.map(({ nodeId, commit }) => ({ nodeId, commit })),
    observed: {
      ...(observed.publishedCommit ? { publishedCommit: observed.publishedCommit } : {}),
      ...(observed.delivery ? { delivery: {
        ...observed.delivery,
        files: observed.delivery.files.map((file) => ({ ...file })),
        removed: [...observed.delivery.removed],
      } } : {}),
    },
  };
}
