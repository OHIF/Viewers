import { eventTarget, metaData } from '@cornerstonejs/core';
import { UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';

import getCommandsModule from './getCommandsModule';
import {
  getShowPercentage,
  setShowPercentage,
  subscribeToShowPercentage,
} from './PleuraBlinePercentage';

const FRAME_1 = 'wadors:/instances/us-1/frames/1';
const FRAME_2 = 'wadors:/instances/us-1/frames/2';
const OTHER = 'wadors:/instances/us-2/frames/1';

/** Each image has its own geometry: 0.5 mm pixels, the second image shifted. */
const planes = {
  [FRAME_1]: { origin: [0, 0, 0], instance: 'us-1' },
  [FRAME_2]: { origin: [0, 0, 0], instance: 'us-1' },
  [OTHER]: { origin: [10, 20, 0], instance: 'us-2' },
};

function provider(type: string, imageId: string) {
  const plane = planes[imageId];
  if (!plane) {
    return;
  }
  if (type === 'imagePlaneModule') {
    return {
      imagePositionPatient: plane.origin,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      rowPixelSpacing: 0.5,
      columnPixelSpacing: 0.5,
      rows: 600,
      columns: 800,
    };
  }
  if (type === 'instance') {
    return { SOPInstanceUID: plane.instance, Rows: 600, Columns: 800 };
  }
}

metaData.addProvider(provider, 100000);

/** A world point of an image, from its pixel (column, row). */
const world = (imageId: string, column: number, row: number) => {
  const [x, y] = planes[imageId].origin;
  return [x + column * 0.5, y + row * 0.5, 0];
};

const annotation = (imageId: string, annotationType: string, from: number[], to: number[]) => ({
  metadata: { toolName: UltrasoundPleuraBLineTool.toolName, referencedImageId: imageId },
  data: {
    annotationType,
    handles: { points: [world(imageId, from[0], from[1]), world(imageId, to[0], to[1])] },
  },
});

function createCommands({ currentImageId = FRAME_1 }: { currentImageId?: string | null } = {}) {
  const viewport = {
    element: document.createElement('div'),
    getCurrentImageId: () => currentImageId,
    getImageIds: () => [FRAME_1, FRAME_2, OTHER],
    render: jest.fn(),
  };
  const toolGroup = {
    getToolInstance: jest.fn(() => ({})),
    getToolConfiguration: jest.fn(() => ({
      startAngle: 45,
      endAngle: 135,
      center: [400, 50],
      innerRadius: 20,
      outerRadius: 500,
    })),
  };
  const servicesManager = {
    services: {
      viewportGridService: { getActiveViewportId: () => 'default' },
      toolGroupService: { getToolGroupForViewport: () => toolGroup },
      cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
    },
  };
  const { definitions } = getCommandsModule({
    servicesManager,
  } as unknown as Parameters<typeof getCommandsModule>[0]);
  return {
    definitions: definitions as Record<
      string,
      { commandFn: (options: Record<string, unknown>) => any }
    >,
    viewport,
  };
}

describe('generateJSON', () => {
  afterEach(() => jest.restoreAllMocks());

  it('gives each annotation the pixels of its own image, by frame', () => {
    jest
      .spyOn(UltrasoundPleuraBLineTool, 'filterAnnotations')
      .mockReturnValue([
        annotation(FRAME_1, 'pleura', [100, 200], [300, 200]),
        annotation(FRAME_2, 'bLine', [150, 210], [150, 400]),
        annotation(OTHER, 'bLine', [10, 20], [30, 40]),
      ] as never);
    const { definitions } = createCommands();

    const json = definitions.generateJSON.commandFn({ labels: ['A-lines'] });

    expect(json.frame_annotations).toEqual({
      0: {
        pleura_lines: [
          [
            [100, 200, 0],
            [300, 200, 0],
          ],
        ],
        b_lines: [],
      },
      1: {
        pleura_lines: [],
        b_lines: [
          [
            [150, 210, 0],
            [150, 400, 0],
          ],
        ],
      },
      // Another image with another origin: its own pixels, not those of the shown image.
      2: {
        pleura_lines: [],
        b_lines: [
          [
            [10, 20, 0],
            [30, 40, 0],
          ],
        ],
      },
    });
    expect(json.AnnotationLabels).toEqual(['A-lines']);
  });

  it('names the instance and the size of the image the viewport shows', () => {
    jest.spyOn(UltrasoundPleuraBLineTool, 'filterAnnotations').mockReturnValue([]);
    const { definitions } = createCommands({ currentImageId: OTHER });

    const json = definitions.generateJSON.commandFn({});

    expect(json).toMatchObject({
      SOPInstanceUID: 'us-2',
      image_size_rows: 600,
      image_size_cols: 800,
      angle1: 45,
      angle2: 135,
      AnnotationLabels: [],
    });
  });

  it('gives nothing before the viewport shows an image', () => {
    const { definitions } = createCommands({ currentImageId: null });
    expect(definitions.generateJSON.commandFn({})).toBeUndefined();
  });
});

describe('setShowPleuraPercentage', () => {
  afterEach(() => setShowPercentage(true));

  it('tells the subscribers of the setting, with no annotation event', () => {
    const listener = jest.fn();
    const dispatch = jest.spyOn(eventTarget, 'dispatchEvent');
    const unsubscribe = subscribeToShowPercentage(listener);
    const { definitions } = createCommands();

    definitions.setShowPleuraPercentage.commandFn({ value: false });
    definitions.setShowPleuraPercentage.commandFn({ value: false });

    expect(getShowPercentage()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();

    unsubscribe();
    definitions.setShowPleuraPercentage.commandFn({ value: true });
    expect(listener).toHaveBeenCalledTimes(1);
    dispatch.mockRestore();
  });
});
