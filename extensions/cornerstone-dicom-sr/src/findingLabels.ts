import { adaptersSR } from '@cornerstonejs/adapters';
import type { StructuredReportFinding } from './structuredReport/types';

type Labels = StructuredReportFinding['labels'];
const freeText = adaptersSR.Cornerstone3D.CodeScheme.codeValues.CORNERSTONEFREETEXT;

/** Project the current label without changing the reported values or any other comments. */
export function findingLabels({ label, labels = [] }: { label?: string; labels?: Labels }): Labels {
  if (label === undefined) {
    return labels;
  }
  const index = labels.findIndex(entry => !entry.value || entry.label === freeText);
  const comment = { label, value: '' };
  if (index === -1) {
    return label ? [comment, ...labels] : labels;
  }
  const result = labels.slice();
  result.splice(index, 1, ...(label ? [comment] : []));
  return result;
}
