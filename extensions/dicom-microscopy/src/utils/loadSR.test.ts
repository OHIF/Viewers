import loadSR from './loadSR';
import { attachSlideOverlay } from './attachSlideOverlay';
import MicroscopyService, { EVENTS } from '../services/MicroscopyService';

const FRAME = '1.2.3';
const LEVEL_FRAME = '1.2.4';
const LINE = [1, 1, 0, 4, 5, 0];
const SQUARE = [0, 0, 0, 3, 0, 0, 3, 3, 0, 0, 3, 0];

const MEANINGS = { 126010: 'Imaging Measurements', 125007: 'Measurement Group' };
const item = (ValueType: string, CodeValue: string, rest = {}) => ({
  ValueType,
  ConceptNameCodeSequence: { CodeValue, CodeMeaning: MEANINGS[CodeValue] },
  ...rest,
});
const tracking = (TextValue: string) => item('TEXT', '112039', { TextValue });
const finding = (CodeValue: string) =>
  item('CODE', '121071', { ConceptCodeSequence: { CodeValue } });
const region = (GraphicType: string, GraphicData: unknown, rest = {}) =>
  item('SCOORD3D', '111030', { GraphicType, GraphicData, ...rest });
// dcmjs gives a sequence of one item as the item itself.
const group = (...items) =>
  item('CONTAINER', '125007', { ContentSequence: items.length === 1 ? items[0] : items });
const report = (...groups) => ({
  displaySetInstanceUID: 'report',
  isOverlayDisplaySet: true,
  instance: {
    ContentTemplateSequence: { TemplateIdentifier: '1500' },
    ContentSequence: item('CONTAINER', '126010', { ContentSequence: groups }),
  },
});

/** The classes of the slide viewer that the loader uses, and a session around them. */
function setup() {
  const shape = (graphicType: string) =>
    class {
      graphicType = graphicType;
      graphicData: unknown;
      frameOfReferenceUID: string;
      constructor({ coordinates, frameOfReferenceUID }) {
        this.graphicData = coordinates;
        this.frameOfReferenceUID = frameOfReferenceUID;
      }
    };
  class Ellipse {
    constructor() {
      throw new Error('Ellipse axes must be perpendicular');
    }
  }
  let count = 0;
  class ROI {
    uid = `roi-${++count}`;
    constructor(options) {
      Object.assign(this, options);
    }
  }
  const module = {
    roi: { ROI },
    scoord3d: {
      Point: shape('POINT'),
      Polyline: shape('POLYLINE'),
      Polygon: shape('POLYGON'),
      Ellipse,
    },
  };
  const show = jest.fn();
  const service = new MicroscopyService({
    servicesManager: { services: { uiNotificationService: { show } } },
    extensionManager: { appConfig: { peerImport: async () => module } },
  });
  const slide = {
    FrameOfReferenceUID: FRAME,
    instances: [{ FrameOfReferenceUID: LEVEL_FRAME }],
  };
  const load = displaySet => loadSR(service, displaySet, slide);
  return { service, show, load };
}

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

it('opens each region read-only with its own label, and names the findings it cannot draw', async () => {
  const { service, show, load } = setup();
  const stored = report(
    group(tracking('ROI #1'), finding('point'), region('POINT', [1, 2, 0])),
    group(tracking('Slide (whole)'), finding('no region')),
    item('CONTAINER', '125007', { ContentSequence: null }),
    group(finding('two'), region('POLYGON', SQUARE), region('POLYLINE', LINE)),
    group(finding('pixels'), region('POLYLINE', [10, 20, 30, 40, 50, 60], { ValueType: 'SCOORD' })),
    group(finding('many'), region('MULTIPOINT', LINE)),
    group(finding('refused'), region('ELLIPSE', SQUARE)),
    group({ ValueType: 'IMAGE' }, tracking('Lesion (left)'), region('POLYLINE', LINE)),
    group(region('POLYGON', SQUARE))
  );

  const data = await load(stored);

  const viewer = new Proxy({}, { get: (calls, name) => (calls[name] ??= jest.fn()) });
  const managed = service.addViewer(viewer, 'pane', document.createElement('div'), stored as never);
  const relabel = jest.fn();
  service.subscribe(EVENTS.RELABEL, relabel);
  const row = { overlay: { slideId: 'slide', ...data } };
  const { signal } = new AbortController();
  await attachSlideOverlay(row, { displaySetInstanceUID: 'slide' }, managed, service, signal);

  const line = [LINE.slice(0, 3), LINE.slice(3)];
  const square = [0, 3, 6, 9].map(start => SQUARE.slice(start, start + 3));
  const opened = service.getAnnotationsForDisplaySet('report');
  expect(
    opened.map(({ roiGraphic, ...annotation }) => [
      annotation.label ?? '',
      roiGraphic.scoord3d.graphicType,
      roiGraphic.scoord3d.graphicData,
    ])
  ).toEqual([
    ['point', 'POINT', [1, 2, 0]],
    ['two', 'POLYGON', square],
    ['two', 'POLYLINE', line],
    ['', 'POLYLINE', line],
    ['', 'POLYGON', square],
  ]);
  expect(opened.every(annotation => annotation.readOnly)).toBe(true);
  expect(relabel).not.toHaveBeenCalled();
  // The slide viewer draws nothing for a region whose only property is a text evaluation.
  expect(data.rois.some(roi => roi.properties.evaluations?.length)).toBe(false);

  expect(show).toHaveBeenCalledTimes(1);
  const { message, type } = show.mock.calls[0][0];
  expect(type).toBe('warning');
  expect(message.match(/"[^"]+"/g)).toEqual([
    '"no region"',
    '"Finding 3"',
    '"pixels"',
    '"many"',
    '"refused"',
  ]);
});

it.each([
  ['Lesion (left)', undefined],
  ['Lesion (2)', undefined],
  ['Lesion (null)', undefined],
  ['Lesion ({left})', undefined],
  ['ROI #1({"color":"rgb(1,2,3)"})', { color: 'rgb(1,2,3)' }],
])('reads the presentation state of %s', async (name, state) => {
  const { show, load } = setup();
  const { rois } = await load(report(group(tracking(name), region('POINT', [1, 2, 0]))));
  expect(rois[0].properties.presentationState).toEqual(state);
  expect(show).not.toHaveBeenCalled();
});

it('never draws a region of another slide, and keeps its siblings on this one', async () => {
  const { show, load } = setup();
  const on = (ReferencedFrameOfReferenceUID: string, x: number) =>
    region('POINT', [x, 1, 0], { ReferencedFrameOfReferenceUID });
  const { rois, labels } = await load(
    report(
      group(finding('mixed'), on(FRAME, 1), on('other', 2), on(LEVEL_FRAME, 3)),
      group(finding('elsewhere'), on('other', 4))
    )
  );
  expect(
    rois.map(({ scoord3d }) => [scoord3d.graphicData[0], scoord3d.frameOfReferenceUID])
  ).toEqual([
    [1, FRAME],
    [3, LEVEL_FRAME],
  ]);
  expect(labels).toEqual(['mixed', 'mixed']);
  expect(show.mock.calls[0][0].message).toContain(
    '"mixed" (region on another slide); "elsewhere" (region on another slide)'
  );
});

it.each([
  [undefined],
  [[1, 2]],
  [[1, 2, 0, 3]],
  [[1, null, 0]],
  [[1, NaN, 0]],
  [[1, Infinity, 0]],
  [[1, '2x', 0]],
  [[1, ' ', 0]],
])('does not draw the coordinates %j, and keeps the next finding', async GraphicData => {
  const { show, load } = setup();
  const { rois, labels } = await load(
    report(
      group(finding('broken'), region('POLYLINE', GraphicData)),
      group(finding('point'), region('POINT', [1, 2, 0]))
    )
  );
  expect(rois.map(roi => roi.scoord3d.graphicData)).toEqual([[1, 2, 0]]);
  expect(labels).toEqual(['point']);
  expect(show.mock.calls[0][0].message).toContain('"broken"');
});

it('rejects a report it cannot interpret, rather than open an empty slide', async () => {
  const { load } = setup();
  const { instance } = report(group(finding('point'), region('POINT', [1, 2, 0])));
  const other = { ...instance, ContentTemplateSequence: { TemplateIdentifier: '2000' } };
  await expect(load({ instance: other })).rejects.toThrow('TID 1500');
  const empty = { ...instance, ContentSequence: null };
  await expect(load({ instance: empty })).rejects.toThrow('TID 1500');
});
