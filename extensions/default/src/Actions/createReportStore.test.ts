import { DicomMetadataStore, utils } from '@ohif/core';
import { endDataSourceSession } from '../dataSourceSession';
import { registerStoredInstanceImageId } from '../utils/registerStoredInstanceImageId';
import createReportAsync from './createReportAsync';
import { createReportStore } from './createReportStore';

jest.mock('@ohif/core', () => ({
  DicomMetadataStore: { addInstances: jest.fn(), endSession: jest.fn() },
  utils: { downloadBlob: jest.fn() },
}));
jest.mock('../utils/dicomWriter', () => ({
  datasetToDicomBlob: () => new Blob([]),
  setNonEnumerableInstanceProperty: jest.fn(),
}));
jest.mock('../utils/registerNaturalizedDatasetForLocalWadouri', () => ({
  registerNaturalizedDatasetsForLocalWadouri: jest.fn(),
}));
jest.mock('../utils/registerStoredInstanceImageId', () => ({
  registerStoredInstanceImageId: jest.fn(),
}));

const report = { StudyInstanceUID: '1', SeriesInstanceUID: '1.2', SOPInstanceUID: '1.2.3' };

function setup(dataSource = 'remote') {
  const dicom = jest.fn().mockResolvedValue({ SOPInstanceUID: report.SOPInstanceUID });
  const getDataSources = () => [{ store: { dicom } }];
  const store = createReportStore({ getDataSources }, { dataSource });
  const resolve = jest
    .fn()
    .mockReturnValue({ StudyInstanceUID: '1', displaySetInstanceUID: 'saved' });
  const show = jest.fn();
  const services = {
    displaySetService: { getDisplaySetForSOPInstanceUID: resolve },
    uiNotificationService: { show },
    uiDialogService: { hide: jest.fn() },
  };
  const save = () =>
    createReportAsync({
      servicesManager: { services } as unknown as AppTypes.ServicesManager,
      getReport: () => store(report),
    });
  return { dicom, store, resolve, show, save };
}

beforeEach(jest.clearAllMocks);

it('publishes after confirmation and resolves the requested SOP, independent of catalog order', async () => {
  const { dicom, resolve, save } = setup();
  let confirm;
  dicom.mockReturnValue(
    new Promise(done => {
      confirm = done;
    })
  );
  const pending = save();
  expect(DicomMetadataStore.addInstances).not.toHaveBeenCalled();
  expect(registerStoredInstanceImageId).not.toHaveBeenCalled();
  confirm({ SOPInstanceUID: report.SOPInstanceUID });
  await expect(pending).resolves.toEqual(['saved']);
  expect(resolve).toHaveBeenCalledWith('1.2.3', '1.2');
  expect(DicomMetadataStore.addInstances).toHaveBeenCalledWith([report], true);
});

it('does not register rejected or mismatched instances', async () => {
  const { dicom, save } = setup();
  dicom.mockRejectedValueOnce(new Error('rejected'));
  await expect(save()).rejects.toThrow('rejected');
  dicom.mockResolvedValueOnce({ SOPInstanceUID: 'other' });
  await expect(save()).rejects.toThrow('did not confirm');
  expect(DicomMetadataStore.addInstances).not.toHaveBeenCalled();
  expect(registerStoredInstanceImageId).not.toHaveBeenCalled();
});

it('never treats a download as remote storage', async () => {
  const { save, resolve, show } = setup('download');
  await expect(save()).resolves.toBeUndefined();
  expect(utils.downloadBlob).toHaveBeenCalled();
  expect(DicomMetadataStore.addInstances).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ type: 'info' }));
});

it('ignores a late receipt after the mode closes', async () => {
  const { save, show } = setup();
  const pending = save();
  endDataSourceSession();
  await expect(pending).resolves.toBeUndefined();
  expect(DicomMetadataStore.addInstances).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});

it('does not switch to an unrelated study if the stored instance cannot be indexed', async () => {
  const { resolve, save, show } = setup();
  resolve.mockReturnValue({ StudyInstanceUID: 'other', displaySetInstanceUID: 'wrong' });
  await expect(save()).rejects.toThrow('unavailable');
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
});
