jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

import { utils } from '@ohif/core';

import getSopClassHandlerModule, {
  extendStructuredReportDisplaySet,
} from './getSopClassHandlerModule';
import { SOPClassHandlerId, SOPClassHandlerId3D } from './id';

const { sopClassDictionary } = utils;

const services = {
  servicesManager: { services: {} },
  extensionManager: {},
};

function reportDisplaySet(instance: Record<string, unknown>) {
  const displaySet: Record<string, any> = {
    displaySetInstanceUID: 'sr-display-set',
    instances: [instance],
  };
  extendStructuredReportDisplaySet(displaySet as never, services as never);
  return displaySet;
}

const report = (overrides: Record<string, unknown> = {}) => ({
  StudyInstanceUID: 'study-1',
  SeriesInstanceUID: 'series-1',
  SOPInstanceUID: 'sop-1',
  SOPClassUID: sopClassDictionary.ComprehensiveSR,
  SeriesNumber: 7,
  imageId: 'wadors:sr-1',
  ConceptNameCodeSequence: { CodeValue: '126000', CodingSchemeDesignator: 'DCM' },
  ContentSequence: [{ ValueType: 'CONTAINER' }],
  ...overrides,
});

describe('getSopClassHandlerModule', () => {
  it('serves the structuredReport handler name of the split rules with extendDisplaySet', () => {
    const handlers = getSopClassHandlerModule(services as never);

    expect(handlers.map(handler => handler.name)).toEqual(['dicom-sr', 'dicom-sr-3d']);
    handlers.forEach(handler => {
      expect(handler.handlerNames).toEqual(['structuredReport']);
      expect(typeof handler.extendDisplaySet).toBe('function');
      // The split rules make every display set: no builder of its own.
      expect(handler).not.toHaveProperty('getDisplaySetsFromSeries');
    });
  });

  // No handler listed the X-Ray Radiation Dose SR SOP class, so the viewer showed
  // a dose report as an unsupported series. The report holds no TID 1500
  // measurements, so it belongs in the SR text viewport.
  it('makes a text SR display set of an X-Ray Radiation Dose SR', () => {
    const handlers = getSopClassHandlerModule(services as never);
    const handler = handlers.find(h =>
      h.sopClassUids.includes(sopClassDictionary.XRayRadiationDoseSR)
    );

    expect(handler?.name).toBe('dicom-sr');
    expect(
      reportDisplaySet(
        report({
          SOPClassUID: sopClassDictionary.XRayRadiationDoseSR,
          // (113701, DCM, "X-Ray Radiation Dose Report"), the root of TID 10001 and TID 10011
          ConceptNameCodeSequence: { CodeValue: '113701', CodingSchemeDesignator: 'DCM' },
        })
      )
    ).toMatchObject({ SOPClassHandlerId, isImagingMeasurementReport: false });
  });
});

describe('extendStructuredReportDisplaySet', () => {
  it('describes the one report that the display set holds', () => {
    const displaySet = reportDisplaySet(report());

    expect(displaySet).toMatchObject({
      Modality: 'SR',
      SOPInstanceUID: 'sop-1',
      SeriesInstanceUID: 'series-1',
      StudyInstanceUID: 'study-1',
      SOPClassHandlerId,
      isImagingMeasurementReport: true,
      isDerivedDisplaySet: true,
      isLoaded: false,
      predecessorImageId: 'wadors:sr-1',
      measurements: [],
    });
    expect(typeof displaySet.load).toBe('function');
    expect(typeof displaySet.resolveReferences).toBe('function');
    // Hydration is gone: a report is loaded or not, and edited as a copy.
    expect(displaySet).not.toHaveProperty('isHydrated');
    expect(displaySet).not.toHaveProperty('isRehydratable');
    expect(displaySet).not.toHaveProperty('addInstances');
  });

  it('names the 3D handler for a Comprehensive 3D SR', () => {
    expect(
      reportDisplaySet(report({ SOPClassUID: sopClassDictionary.Comprehensive3DSR }))
        .SOPClassHandlerId
    ).toBe(SOPClassHandlerId3D);
  });

  it('does not read a measurement report stored without its content as one', () => {
    const displaySet = reportDisplaySet(report({ ContentSequence: undefined }));

    expect(displaySet.isImagingMeasurementReport).toBe(false);
    expect(displaySet.messages.messages.map(message => message.id)).toHaveLength(1);
  });

  it('holds exactly one SOP instance and never grows', () => {
    const twoInstances = { displaySetInstanceUID: 'x', instances: [report(), report()] };
    expect(() =>
      extendStructuredReportDisplaySet(twoInstances as never, services as never)
    ).toThrow('one SOP instance');
    expect(() =>
      extendStructuredReportDisplaySet(
        { displaySetInstanceUID: 'y', instances: [report()] } as never,
        { ...services, addedInstances: [report()] } as never
      )
    ).toThrow('new display set');
  });
});
