import { getToolbarModule } from './getToolbarModule';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('@ohif/extension-default', () => ({ useUIStateStore: { getState: jest.fn() } }));
jest.mock('./components/LogicalContourOperationsOptions', () => () => null);
jest.mock('./components/SimplifyContourOptions', () => () => null);
jest.mock('./components/SmoothContoursOptions', () => () => null);

const mask = {
  type: 'Labelmap',
  mode: 'edit',
  readOnly: false,
  active: false,
  segments: { 1: {} } as object,
};
const contours = { ...mask, type: 'Contour' };
const stored = { mode: 'view', readOnly: true };
const active = { active: true };
const empty = { segments: {} };

type Row = typeof mask;

/** What a tool gets for a viewport that lists these segmentations. */
function evaluateTool(rows: Row[], type?: string) {
  const servicesManager = {
    services: {
      segmentationService: {
        getSegmentationRepresentations: () => rows,
        getActiveSegmentation: () => rows.find(row => row.active) ?? null,
      },
      toolbarService: { getToolNameForButton: () => 'CircularBrush' },
      toolGroupService: {
        getToolGroupForViewport: () => ({
          hasTool: () => true,
          getActivePrimaryMouseButtonTool: () => 'CircularBrush',
        }),
      },
    },
  } as unknown as Parameters<typeof getToolbarModule>[0]['servicesManager'];
  const { evaluate } = getToolbarModule({ servicesManager } as Parameters<
    typeof getToolbarModule
  >[0]).find(({ name }) => name === 'evaluate.cornerstone.segmentation');
  return (evaluate as (props: unknown) => unknown)({
    viewportId: 'pane',
    button: { id: 'Tool', props: { evaluateProps: { segmentationRepresentationType: type } } },
    toolNames: ['CircularBrush'],
  });
}

describe('evaluate.cornerstone.segmentation', () => {
  const NONE = 'SegmentationPanel:No segmentations available';
  const SELECT = 'SegmentationPanel:Select a segmentation';
  const READ_ONLY = 'Common:Read only';
  const ADD = 'SegmentationPanel:Add segment to enable this tool';

  it.each<[string, Row[], string | undefined, string]>([
    ['nothing listed', [], 'Labelmap', NONE],
    ['none active', [mask], 'Labelmap', SELECT],
    ['none active, all read-only', [{ ...mask, ...stored }], 'Labelmap', READ_ONLY],
    ['none active, one read-only', [{ ...mask, ...stored }, mask], 'Labelmap', SELECT],
    ['a read-only target', [{ ...mask, ...stored, ...active }], 'Labelmap', READ_ONLY],
    [
      'a read-only target beside an editable one of its type',
      [mask, { ...mask, ...stored, ...active }],
      'Labelmap',
      READ_ONLY,
    ],
    [
      'an editable target, and only read-only ones of the type of the tool',
      [
        { ...mask, ...active },
        { ...contours, ...stored },
      ],
      'Contour',
      READ_ONLY,
    ],
    [
      'a read-only target, for a tool without a type',
      [mask, { ...contours, ...stored, ...active }],
      undefined,
      READ_ONLY,
    ],
    ['a target without segments', [{ ...mask, ...active, ...empty }], 'Labelmap', ADD],
    [
      'one of its type without segments, beside an active one that has some',
      [
        { ...mask, ...empty },
        { ...contours, ...active },
      ],
      'Labelmap',
      ADD,
    ],
  ])('disables a tool for %s', (_case, rows, type, disabledText) => {
    expect(evaluateTool(rows, type)).toEqual({ disabled: true, disabledText });
  });

  it.each<[string, Row[], string | undefined]>([
    ['an editable target', [{ ...mask, ...active }], 'Labelmap'],
    [
      'an editable target beside a read-only one',
      [
        { ...mask, ...stored },
        { ...mask, ...active },
      ],
      'Labelmap',
    ],
    [
      'a read-only target of another type beside an editable one of its own',
      [{ ...contours, ...stored, ...active }, { ...mask, ...stored }, mask],
      'Labelmap',
    ],
    [
      'one of its type with segments, beside an active one without',
      [mask, { ...contours, ...active, ...empty }],
      'Labelmap',
    ],
    [
      'an editable target, for a tool without a type',
      [
        { ...contours, ...stored },
        { ...mask, ...active },
      ],
      undefined,
    ],
  ])('enables a tool for %s', (_case, rows, type) => {
    expect(evaluateTool(rows, type)).toEqual({ disabled: false, isActive: true });
  });
});
