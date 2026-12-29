import { displaySetRegistry, metaData, Enums as csEnums } from '@cornerstonejs/core';
import dcmjs from 'dcmjs';
import DisplaySetService from '../../../platform/core/src/services/DisplaySetService/DisplaySetService';
import {
  extendEcgDisplaySet,
  extendWholeSlideDisplaySet,
  getSopClassHandlerModule,
} from './getSopClassHandlerModule';

jest.mock('@ohif/extension-default', () => ({
  dicomWebUtils: jest.requireActual('../../default/src/DicomWebDataSource/utils'),
}));

const { MetadataModules, ViewportType } = csEnums;

const TWELVE_LEAD_ECG_WAVEFORM_STORAGE = '1.2.840.10008.5.1.4.1.1.9.1.1';
const VL_WHOLE_SLIDE_MICROSCOPY_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.77.1.6';
const SLIDE_HANDLER_ID =
  '@ohif/extension-cornerstone.sopClassHandlerModule.DicomMicroscopySopClassHandler';
const ECG_HANDLER_ID = '@ohif/extension-cornerstone.sopClassHandlerModule.DicomEcgSopClassHandler';

const imageIdOf = (SeriesInstanceUID, SOPInstanceUID) =>
  `wadors:https://pacs/studies/1.2.3/series/${SeriesInstanceUID}/instances/${SOPInstanceUID}/frames/1`;

/** A 12-lead ECG of two channels of two samples. */
const ecgInstance = (SOPInstanceUID = '1.2.3.9.1') => ({
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.9',
  SOPInstanceUID,
  SOPClassUID: TWELVE_LEAD_ECG_WAVEFORM_STORAGE,
  Modality: 'ECG',
  SeriesNumber: 9,
  SeriesDescription: 'Resting ECG',
  imageId: imageIdOf('1.2.3.9', SOPInstanceUID),
  WaveformSequence: [
    {
      NumberOfWaveformChannels: 2,
      NumberOfWaveformSamples: 2,
      SamplingFrequency: 500,
      WaveformBitsAllocated: 16,
      WaveformSampleInterpretation: 'SS',
      MultiplexGroupLabel: '12 Lead ECG',
      ChannelDefinitionSequence: [
        { ChannelSourceSequence: [{ CodeMeaning: 'Lead I' }] },
        { ChannelSourceSequence: [{ CodeMeaning: 'Lead II' }] },
      ],
      WaveformData: {},
    },
  ],
});

/** A level of the image pyramid of a slide. */
const slideLevel = (SOPInstanceUID, NumberOfFrames) => ({
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.7',
  SOPInstanceUID,
  SOPClassUID: VL_WHOLE_SLIDE_MICROSCOPY_IMAGE_STORAGE,
  Modality: 'SM',
  SeriesNumber: 7,
  SeriesDescription: 'Slide',
  FrameOfReferenceUID: '1.2.3.7.0',
  NumberOfFrames,
  imageId: imageIdOf('1.2.3.7', SOPInstanceUID),
});

let dataSource;
let extensionManager;
let servicesManager;

beforeEach(() => {
  dataSource = {
    retrieve: { getWadoDicomWebClient: () => ({ getDICOMwebMetadata: jest.fn() }) },
  };
  extensionManager = {
    getActiveDataSource: () => [dataSource],
    getDataSources: () => [dataSource],
    getActiveDataSourceDefinition: () => ({ sourceName: 'dicomweb' }),
  };
  servicesManager = {
    services: {
      userAuthenticationService: { getAuthorizationHeader: () => ({}) },
      customizationService: { getCustomization: () => undefined },
    },
  };
});

afterEach(() => {
  displaySetRegistry.clear();
});

describe('the ECG and whole slide SOP class handlers', () => {
  it('serve the ecg and wholeSlide handler names of the split rules', () => {
    expect(getSopClassHandlerModule().map(handler => handler.handlerNames)).toEqual([
      ['wholeSlide'],
      ['ecg'],
    ]);
  });

  it('give an ECG display set the image id its viewport reads and the waveform of that id, and register no display set', () => {
    const instance = ecgInstance();
    const displaySet = { displaySetInstanceUID: 'ecg-ds', instances: [instance] };

    extendEcgDisplaySet(displaySet, { servicesManager });

    expect(displaySet).toMatchObject({
      viewportType: ViewportType.ECG,
      imageId: instance.imageId,
      imageIds: [instance.imageId],
      instance,
      SOPInstanceUID: instance.SOPInstanceUID,
      label: 'Resting ECG',
    });
    expect(metaData.get(MetadataModules.ECG, instance.imageId)).toMatchObject({
      numberOfWaveformChannels: 2,
      numberOfWaveformSamples: 2,
    });
    expect(displaySetRegistry.has('ecg-ds')).toBe(false);
  });

  it('uses the web client and thumbnail of the series owner even when a different source is active', () => {
    const getWadoDicomWebClient = jest.fn(() => ({ getDICOMwebMetadata: jest.fn() }));
    const getGetThumbnailSrc = jest.fn();
    const named = { retrieve: { getWadoDicomWebClient, getGetThumbnailSrc } };
    extensionManager.getDataSources = name => (name === 'slides' ? [named] : undefined);
    const displaySet = {
      displaySetInstanceUID: 'slide-ds',
      dataSourceName: 'slides',
      instances: [slideLevel('1.2.3.7.1', 4)],
    };
    extendWholeSlideDisplaySet(displaySet, { extensionManager });
    expect(getWadoDicomWebClient).toHaveBeenCalledTimes(1);
    expect(getGetThumbnailSrc).toHaveBeenCalledTimes(1);
  });

  it('give a slide display set the image ids of every level and the web client of its first, and register no display set', () => {
    const levels = [slideLevel('1.2.3.7.1', 4), slideLevel('1.2.3.7.2', 1)];
    levels[1].FrameOfReferenceUID = '1.2.3.7.6';
    const displaySet = { displaySetInstanceUID: 'slide-ds', instances: levels };

    extendWholeSlideDisplaySet(displaySet, { extensionManager });

    expect(displaySet).toMatchObject({
      viewportType: ViewportType.WHOLE_SLIDE,
      imageIds: levels.map(level => level.imageId),
      // The top of the pyramid: the level with the fewest frames.
      firstInstance: levels[1],
      instances: levels,
    });
    const webClient = metaData.get(MetadataModules.WADO_WEB_CLIENT, levels[0].imageId);
    // The viewport reads the metadata of a level from what the viewer loaded.
    // dcmjs warns once for each OHIF field of the instance, such as `imageId`.
    const level = dcmjs.log.getLevel();
    dcmjs.log.setLevel('error');
    try {
      const metadata = webClient.getDICOMwebMetadata(levels[1].imageId);
      expect(metadata['00080018'].Value).toEqual(['1.2.3.7.2']);
      expect(metadata['00200052'].Value).toEqual([levels[0].FrameOfReferenceUID]);
      expect(levels[1].FrameOfReferenceUID).toBe('1.2.3.7.6');
      expect(() => webClient.getDICOMwebMetadata('another-slide')).toThrow(/does not belong/);
    } finally {
      dcmjs.log.setLevel(level);
    }
    expect(displaySetRegistry.has('slide-ds')).toBe(false);
  });
});

// DisplaySetService is the one registration path: the handlers give the
// display set its fields, the service registers it and ends the registration.
describe('DisplaySetService with the ECG and whole slide handlers', () => {
  let service;

  const startSession = () => {
    const [slideHandler, ecgHandler] = getSopClassHandlerModule();
    const handlers = { [SLIDE_HANDLER_ID]: slideHandler, [ECG_HANDLER_ID]: ecgHandler };
    service.init({ ...extensionManager, getModuleEntry: id => handlers[id] }, [
      SLIDE_HANDLER_ID,
      ECG_HANDLER_ID,
    ]);
  };

  beforeEach(() => {
    service = new DisplaySetService({ servicesManager });
    startSession();
  });

  afterEach(() => {
    service.onModeExit();
  });

  it('registers the ECG and the slide that the default split rules make, with the fields their viewports read', () => {
    const ecg = ecgInstance();
    const levels = [slideLevel('1.2.3.7.1', 4), slideLevel('1.2.3.7.2', 1)];
    const added = service.makeDisplaySets([ecg, ...levels]);
    const ecgDisplaySet = added.find(displaySet => displaySet.handler === 'ecg');
    const slide = added.find(displaySet => displaySet.handler === 'wholeSlide');

    expect(displaySetRegistry.get(ecgDisplaySet.displaySetInstanceUID)).toBe(ecgDisplaySet);
    expect(displaySetRegistry.findIds(ecg.imageId)).toEqual([ecgDisplaySet.displaySetInstanceUID]);
    expect(ecgDisplaySet.imageId).toBe(ecg.imageId);

    expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);
    expect([...slide.imageIds].sort()).toEqual(levels.map(level => level.imageId).sort());
    expect(metaData.get(MetadataModules.WADO_WEB_CLIENT, slide.imageIds[0])).toBeDefined();
    // Neither one is an image display set: the service gave them no volume.
    expect(ecgDisplaySet.volumeId).toBeUndefined();
    expect(slide.volumeId).toBeUndefined();
  });

  it('registers a slide again with a level that arrives later', () => {
    const levels = [slideLevel('1.2.3.7.1', 4), slideLevel('1.2.3.7.2', 1)];
    const [slide] = service.makeDisplaySets(levels);
    const late = slideLevel('1.2.3.7.3', 16);

    service.makeDisplaySets([...levels, late]);

    expect(displaySetRegistry.findIds(late.imageId)).toEqual([slide.displaySetInstanceUID]);
    expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);
    expect(slide.imageIds).toHaveLength(3);
  });

  it('removes the registration of an ECG that is removed, and keeps the slide', () => {
    const [ecgDisplaySet] = service.makeDisplaySets([ecgInstance()]);
    const [slide] = service.makeDisplaySets([slideLevel('1.2.3.7.1', 4)]);

    service.deleteDisplaySet(ecgDisplaySet.displaySetInstanceUID);

    expect(displaySetRegistry.has(ecgDisplaySet.displaySetInstanceUID)).toBe(false);
    expect(displaySetRegistry.findIds(ecgDisplaySet.imageId)).toEqual([]);
    expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);
  });

  it('ends both registrations with the session without the metadata cache being cleared, and registers a kept slide again', () => {
    const [ecgDisplaySet] = service.makeDisplaySets([ecgInstance()]);
    const [slide] = service.makeDisplaySets([slideLevel('1.2.3.7.1', 4)]);

    service.onModeExit();

    expect(displaySetRegistry.has(ecgDisplaySet.displaySetInstanceUID)).toBe(false);
    expect(displaySetRegistry.has(slide.displaySetInstanceUID)).toBe(false);
    expect(displaySetRegistry.findIds(slide.imageIds[0])).toEqual([]);

    // A mode that keeps the slide adds it back in the next session.
    startSession();
    service.addDisplaySets(slide);
    expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);
  });
});
