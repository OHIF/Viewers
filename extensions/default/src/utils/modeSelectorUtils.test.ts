import { act, renderHook } from '@testing-library/react';

import {
  addLoadedModalities,
  fetchStudyEnvelope,
  getDataSourcePathSegment,
  hasUsableModalities,
  isSamePath,
  modalitiesStringFromSet,
  normalizeModalitiesString,
  resolveStudyModalities,
  useLoadedModalities,
  usePreservedViewerSearch,
} from './modeSelectorUtils';

jest.mock('@ohif/core', () => ({
  DicomMetadataStore: {
    EVENTS: { SERIES_ADDED: 'seriesAdded', INSTANCES_ADDED: 'instancesAdded' },
    getStudy: jest.fn(),
    subscribe: jest.fn(),
  },
  utils: {
    formatPN: jest.fn(name => `${name}`),
  },
}));

jest.mock('@ohif/app', () => ({
  preserveQueryParameters: jest.requireActual(
    '../../../../platform/app/src/utils/preserveQueryParameters'
  ).preserveQueryParameters,
}));

const { DicomMetadataStore } = jest.requireMock('@ohif/core');

/** Builds a data source whose study search returns `studyRow` and series search returns `seriesRows`. */
function makeDataSource(
  studyRow: Record<string, unknown> | null,
  seriesRows: { modality?: string }[]
) {
  return {
    query: {
      studies: {
        search: jest
          .fn()
          .mockResolvedValue(studyRow ? [{ studyInstanceUid: '1.2.3', ...studyRow }] : []),
      },
      series: {
        search: jest.fn().mockResolvedValue(seriesRows),
      },
    },
  };
}

/** Study as stored in `DicomMetadataStore`, one instance per listed modality. */
function loadedStudy(modalities: string[]) {
  return {
    series: modalities.map(Modality => ({
      instances: [{ Modality, PatientID: 'P1', StudyDescription: 'Desc' }],
    })),
  };
}

/** Renders the hook and returns its value. */
function preservedSearch(...args: Parameters<typeof usePreservedViewerSearch>): string {
  return renderHook(() => usePreservedViewerSearch(...args)).result.current;
}

describe('modeSelectorUtils', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    DicomMetadataStore.getStudy.mockReturnValue(null);
  });

  describe('normalizeModalitiesString', () => {
    it('replaces slash separators with backslashes', () => {
      expect(normalizeModalitiesString('CT/PT')).toBe('CT\\PT');
      expect(normalizeModalitiesString(undefined)).toBe('');
    });
  });

  describe('hasUsableModalities', () => {
    it('returns false for empty or whitespace-only modalities', () => {
      expect(hasUsableModalities()).toBe(false);
      expect(hasUsableModalities('')).toBe(false);
      expect(hasUsableModalities('   ')).toBe(false);
      expect(hasUsableModalities('\\')).toBe(false);
    });

    it('returns true when at least one modality is present', () => {
      expect(hasUsableModalities('CT/PT')).toBe(true);
      expect(hasUsableModalities('CT\\PT')).toBe(true);
    });
  });

  describe('modalitiesStringFromSet', () => {
    it('sorts and normalizes modality separators', () => {
      expect(modalitiesStringFromSet(new Set(['PT', 'CT', 'SEG']))).toBe('CT\\PT\\SEG');
      expect(modalitiesStringFromSet(new Set())).toBe('');
    });
  });

  describe('resolveStudyModalities', () => {
    it('uses study-level modalities when present without a series search', async () => {
      const dataSource = makeDataSource(null, [{ modality: 'MR' }]);

      const result = await resolveStudyModalities('1.2.3', dataSource, 'PT/CT');

      expect(result).toBe('PT\\CT');
      expect(dataSource.query.series.search).not.toHaveBeenCalled();
    });

    it('falls back to series search when study modalities are missing', async () => {
      const dataSource = makeDataSource(null, [
        { modality: 'PT' },
        { modality: 'CT' },
        { modality: 'SEG' },
        { modality: '' },
      ]);

      const result = await resolveStudyModalities('1.2.3', dataSource, '');

      expect(result).toBe('CT\\PT\\SEG');
      expect(dataSource.query.series.search).toHaveBeenCalledWith('1.2.3');
    });

    it('merges loaded metadata with series search', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['CT', 'PT']));
      const dataSource = makeDataSource(null, [{ modality: 'CT' }, { modality: 'SR' }]);

      const result = await resolveStudyModalities('1.2.3', dataSource, '');

      expect(result).toBe('CT\\PT\\SR');
    });

    it('uses series search when only some series are loaded (lazy study loading)', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['SEG']));
      const dataSource = makeDataSource(null, [
        { modality: 'PT' },
        { modality: 'CT' },
        { modality: 'SEG' },
      ]);

      const result = await resolveStudyModalities('1.2.3', dataSource, '');

      expect(result).toBe('CT\\PT\\SEG');
    });

    it('uses loaded metadata when the data source has no series search', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['PT', 'CT']));

      const result = await resolveStudyModalities('1.2.3', null, '');

      expect(result).toBe('CT\\PT');
    });

    it('uses loaded metadata when the series search fails', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['PT', 'CT']));
      const dataSource = makeDataSource(null, []);
      dataSource.query.series.search.mockRejectedValue(new Error('network'));

      const result = await resolveStudyModalities('1.2.3', dataSource, '');

      expect(result).toBe('CT\\PT');
    });
  });

  describe('fetchStudyEnvelope', () => {
    it('uses study-level modalities from the study search', async () => {
      const dataSource = makeDataSource({ modalities: 'CT/PT', description: 'PET/CT' }, []);

      const envelope = await fetchStudyEnvelope('1.2.3', dataSource);

      expect(envelope).toEqual({
        modalitiesToCheck: 'CT\\PT',
        study: { studyInstanceUid: '1.2.3', modalities: 'CT\\PT', description: 'PET/CT' },
      });
      expect(dataSource.query.series.search).not.toHaveBeenCalled();
    });

    it('fills in missing study modalities from loaded and searched series', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['SEG']));
      const dataSource = makeDataSource({ modalities: '', description: 'PET/CT' }, [
        { modality: 'PT' },
        { modality: 'CT' },
      ]);

      const envelope = await fetchStudyEnvelope('1.2.3', dataSource);

      expect(envelope).toEqual({
        modalitiesToCheck: 'CT\\PT\\SEG',
        study: { studyInstanceUid: '1.2.3', modalities: 'CT\\PT\\SEG', description: 'PET/CT' },
      });
    });

    it('falls back to loaded metadata plus series search when the study search fails', async () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['CT']));
      const dataSource = makeDataSource(null, [{ modality: 'PT' }]);
      dataSource.query.studies.search.mockRejectedValue(new Error('network'));

      const envelope = await fetchStudyEnvelope('1.2.3', dataSource);

      expect(envelope?.modalitiesToCheck).toBe('CT\\PT');
      expect(envelope?.study).toMatchObject({
        StudyInstanceUID: '1.2.3',
        modalities: 'CT\\PT',
        mrn: 'P1',
        description: 'Desc',
        instances: 1,
      });
    });

    it('returns null when nothing is loaded and no source returns modalities', async () => {
      const dataSource = makeDataSource(null, []);

      expect(await fetchStudyEnvelope('1.2.3', dataSource)).toBeNull();
    });
  });

  describe('fetchStudyEnvelope with a data source that ignores the study filter', () => {
    it('uses the row of the requested study', async () => {
      const dataSource = makeDataSource(null, []);
      dataSource.query.studies.search.mockResolvedValue([
        { studyInstanceUid: '9.9.9', modalities: 'MR' },
        { studyInstanceUid: '1.2.3', modalities: 'CT' },
      ]);

      const envelope = await fetchStudyEnvelope('1.2.3', dataSource);

      expect(envelope?.modalitiesToCheck).toBe('CT');
    });
  });

  describe('addLoadedModalities', () => {
    const envelope = { modalitiesToCheck: 'CT', study: { mrn: 'P1', modalities: 'CT' } };

    it('adds only the modalities the envelope lacks', () => {
      expect(addLoadedModalities('1.2.3', envelope, 'CT\\PT')).toEqual({
        modalitiesToCheck: 'CT\\PT',
        study: { mrn: 'P1', modalities: 'CT\\PT' },
      });
      expect(addLoadedModalities('1.2.3', envelope, 'CT')).toBe(envelope);
      expect(addLoadedModalities('1.2.3', envelope, '')).toBe(envelope);
    });

    it('builds an envelope from the loaded series when the searches returned nothing', () => {
      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['SM']));

      const result = addLoadedModalities('1.2.3', null, 'SM');

      expect(result?.modalitiesToCheck).toBe('SM');
      expect(result?.study).toMatchObject({ StudyInstanceUID: '1.2.3', mrn: 'P1' });
      expect(addLoadedModalities('1.2.3', null, '')).toBeNull();
    });
  });

  describe('useLoadedModalities', () => {
    it('updates as series load and unsubscribes on unmount', () => {
      const listeners = new Set<() => void>();
      DicomMetadataStore.subscribe.mockImplementation((_event, listener) => {
        listeners.add(listener);
        return { unsubscribe: () => listeners.delete(listener) };
      });

      const { result, unmount } = renderHook(() => useLoadedModalities('1.2.3'));
      expect(result.current).toBe('');

      DicomMetadataStore.getStudy.mockReturnValue(loadedStudy(['PT', 'CT']));
      act(() => listeners.forEach(listener => listener()));
      expect(result.current).toBe('CT\\PT');

      unmount();
      expect(listeners.size).toBe(0);
    });
  });

  describe('isSamePath', () => {
    it('ignores trailing slashes only', () => {
      expect(isSamePath('/basic/', '/basic')).toBe(true);
      expect(isSamePath('/', '/')).toBe(true);
      expect(isSamePath('/basic', '/basic/ohif')).toBe(false);
    });
  });

  describe('getDataSourcePathSegment', () => {
    const modes = [{ routeName: 'viewer' }, { routeName: 'segmentation' }];
    const withDataSources = (...names: string[]) =>
      ({ getDataSources: name => (names.includes(name) ? [{}] : undefined) }) as any;

    it('returns a data source that shares its name with a mode', () => {
      expect(
        getDataSourcePathSegment('/segmentation/viewer', modes, withDataSources('viewer'))
      ).toBe('viewer');
    });

    it('ignores a segment that is not a registered data source', () => {
      expect(
        getDataSourcePathSegment('/segmentation/viewer', modes, withDataSources('dicomweb'))
      ).toBeUndefined();
    });
  });

  describe('usePreservedViewerSearch', () => {
    it('does not repeat a value when a configured key is also a built-in one', () => {
      const customizationService = { getValue: jest.fn().mockReturnValue(['theme']) };

      const search = preservedSearch(
        '?theme=dark',
        customizationService as unknown as Parameters<typeof usePreservedViewerSearch>[1]
      );

      expect(new URLSearchParams(search).getAll('theme')).toEqual(['dark']);
    });

    it('keeps preserved params once and leaves other params alone', () => {
      const search = preservedSearch('?StudyInstanceUIDs=1.2.3&configUrl=a.json&theme=dark');
      const params = new URLSearchParams(search);

      expect(params.getAll('configUrl')).toEqual(['a.json']);
      expect(params.getAll('theme')).toEqual(['dark']);
      expect(params.getAll('StudyInstanceUIDs')).toEqual(['1.2.3']);
    });

    it('keeps repeated values of a preserved param without duplicating them', () => {
      const search = preservedSearch('?customization=a&customization=b');

      expect(new URLSearchParams(search).getAll('customization')).toEqual(['a', 'b']);
    });

    it('includes keys added through the customization service', () => {
      const customizationService = {
        getValue: jest.fn().mockReturnValue(['site']),
      };

      const search = preservedSearch(
        '?site=x&other=y',
        customizationService as unknown as Parameters<typeof usePreservedViewerSearch>[1]
      );
      const params = new URLSearchParams(search);

      expect(params.getAll('site')).toEqual(['x']);
      expect(params.getAll('other')).toEqual(['y']);
    });

    it('returns an empty string when there are no params', () => {
      expect(preservedSearch('')).toBe('');
    });
  });
});
