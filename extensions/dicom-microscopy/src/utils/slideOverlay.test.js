import getSourceDisplaySet, { configureSlideOverlay } from './getSourceDisplaySet';
import { attachSlideOverlay } from './attachSlideOverlay';
import loadAnnotation from './loadAnnotation';

const mockRetrieve = jest.fn();
jest.mock('./dicomWebClient', () => () => ({ client: { retrieveSeriesMetadata: mockRetrieve } }));

function makeSlide(id, study = 'study') {
  return {
    displaySetInstanceUID: id,
    SeriesInstanceUID: id,
    StudyInstanceUID: study,
    Modality: 'SM',
    FrameOfReferenceUID: 'shared-frame',
    instances: [{ SOPInstanceUID: id + '-level', FrameOfReferenceUID: id + '-frame' }],
  };
}

function makeOverlay(instance = {}) {
  return {
    displaySetInstanceUID: 'overlay',
    StudyInstanceUID: 'study',
    SOPInstanceUID: 'ann-2',
    instance,
  };
}

const a = makeSlide('a');
const b = makeSlide('b');

it('requires one slide, in this study and data source, honoring every referenced level', () => {
  const rows = [a, b, makeSlide('b', 'other-study')];
  const ambiguous = makeOverlay({ FrameOfReferenceUID: 'shared-frame' });
  expect(getSourceDisplaySet(rows, ambiguous)).toBeUndefined();
  expect(getSourceDisplaySet([a], { ...ambiguous, dataSourceName: 'first' })).toBe(a);
  expect(
    getSourceDisplaySet([{ ...a, dataSourceName: 'second' }], {
      ...ambiguous,
      dataSourceName: 'first',
    })
  ).toBeUndefined();
  const explicit = makeOverlay({
    ReferencedSeriesSequence: {
      SeriesInstanceUID: 'b',
      ReferencedInstanceSequence: { ReferencedSOPInstanceUID: 'b-level' },
    },
  });
  expect(getSourceDisplaySet(rows, explicit)).toBe(b);
  expect(getSourceDisplaySet([a], explicit)).toBeUndefined();
  expect(getSourceDisplaySet([{ ...b, instances: [] }], explicit)).toBeUndefined();
  expect(
    getSourceDisplaySet(rows, { ...explicit, ReferencedFrameOfReferenceUID: 'a-frame' })
  ).toBeUndefined();
  expect(getSourceDisplaySet(rows, makeOverlay({ FrameOfReferenceUID: 'b-frame' }))).toBe(b);
  const sr = makeOverlay({
    CurrentRequestedProcedureEvidenceSequence: [
      { ReferencedSeriesSequence: [{ SeriesInstanceUID: 'b' }] },
    ],
  });
  expect(getSourceDisplaySet(rows, sr)).toBe(b);
});

it('never commits an overlay cancelled or replaced during decode', async () => {
  const row = makeOverlay();
  const catalog = [a];
  const load = jest.fn(async () => ({ labels: ['A'] }));
  configureSlideOverlay(row, { getActiveDisplaySets: () => catalog }, load);
  const controller = new AbortController();
  const pending = row.load({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(row.overlay).toBeUndefined();
  const changing = row.load();
  catalog.push(b);
  await expect(changing).rejects.toThrow(/changed/);
  expect(row.resolveReferences()).toEqual([]);
  await expect(row.load()).rejects.toThrow(/unique slide/);
  expect(row.overlay).toBeUndefined();
  catalog.shift();
  await row.load();
  await row.load();
  expect(load).toHaveBeenCalledTimes(3);
  expect(row.overlay).toMatchObject({ slideId: 'b', labels: ['A'] });
});

it('prepares only the selected ANN instance and propagates retrieval errors', async () => {
  const metadata = uid => ({ '00080018': { Value: [uid] } });
  mockRetrieve.mockResolvedValue([metadata('ann-1'), metadata('ann-2')]);
  const decode = jest.fn(({ metadata }) => ({ metadata }));
  const opts = {
    servicesManager: {},
    extensionManager: {},
    signal: new AbortController().signal,
    microscopyService: {
      importDicomMicroscopyViewer: async () => ({
        metadata: { MicroscopyBulkSimpleAnnotations: decode },
      }),
    },
    displaySet: makeOverlay(),
  };
  await expect(loadAnnotation(opts)).resolves.toEqual({
    groups: [{ metadata: metadata('ann-2') }],
  });
  expect(decode).toHaveBeenCalledTimes(1);
  mockRetrieve.mockRejectedValueOnce(new Error('network'));
  await expect(loadAnnotation(opts)).rejects.toThrow('network');
  mockRetrieve.mockResolvedValueOnce([metadata('unrelated')]);
  await expect(loadAnnotation(opts)).rejects.toThrow(/no matching/);
});

it('attaches groups to the requesting viewer, never another slide or a closed pane', async () => {
  const group = { AnnotationGroupSequence: [{ AnnotationGroupUID: 'group' }] };
  const row = { overlay: { slideId: 'a', groups: [group] } };
  const viewer = {
    addAnnotationGroups: jest.fn(),
    showAnnotationGroup: jest.fn(),
    setAnnotationGroupStyle: jest.fn(),
  };
  const controller = new AbortController();
  const manager = { viewer, addRoiGraphicWithLabel: jest.fn() };
  const microscopy = { getAnnotation: jest.fn() };
  const mount = slide => attachSlideOverlay(row, slide, manager, microscopy, controller.signal);
  await expect(mount(b)).rejects.toThrow(/another slide/);
  expect(viewer.addAnnotationGroups).not.toHaveBeenCalled();
  const pending = mount(a);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(viewer.showAnnotationGroup).not.toHaveBeenCalled();
  await attachSlideOverlay(row, a, manager, microscopy, new AbortController().signal);
  expect(viewer.showAnnotationGroup).toHaveBeenCalledWith('group');
});

it('finds an annotation on a slide from a different member of the same merge', () => {
  const slide = { ...makeSlide('sm'), dataSourceName: 'slides', mergedDataSourceName: 'joined' };
  const ann = { ...makeOverlay(), dataSourceName: 'annotations', mergedDataSourceName: 'joined' };
  expect(getSourceDisplaySet([slide], ann)).toBe(slide);
  expect(
    getSourceDisplaySet([slide], { ...ann, mergedDataSourceName: 'separate' })
  ).toBeUndefined();
});
