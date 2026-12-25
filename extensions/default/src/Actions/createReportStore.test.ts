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

it('shows the error of every failed save, also when it is the same one again', async () => {
  const { dicom, save, show } = setup();
  const refusal = new Error('request failed');
  dicom.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal);

  await expect(save()).rejects.toBe(refusal);
  await expect(save()).rejects.toBe(refusal);
  await expect(save()).resolves.toEqual(['saved']);

  const shown = show.mock.calls.map(([notification]) => notification);
  expect(shown.map(({ type }) => type)).toEqual(['error', 'error', 'success']);
  for (const error of shown.slice(0, 2)) {
    expect(error).toMatchObject({
      message: 'request failed',
      allowDuplicates: true,
      duration: 8000,
    });
    // With an id, a second failure would only rewrite the first notification.
    expect(error).not.toHaveProperty('id');
  }
  expect(shown[2]).not.toHaveProperty('allowDuplicates');
  expect(shown[2]).not.toHaveProperty('duration');
});

describe('the error of an earlier attempt', () => {
  // A session knows nothing of the errors of the one before.
  beforeEach(endDataSourceSession);

  /** One viewer with several objects. Each error on the screen has the id that `show` gave it. */
  function viewer(firstId = 1) {
    const { store, resolve } = setup();
    const onScreen = new Map<number, string>();
    let nextId = firstId;
    const uiNotificationService = {
      show: jest.fn(({ type, message }) => {
        const id = nextId++;
        if (type === 'error') {
          onScreen.set(id, message);
        }
        return id;
      }),
      hide: jest.fn(id => void onScreen.delete(id)),
    };
    const servicesManager = {
      services: {
        displaySetService: { getDisplaySetForSOPInstanceUID: resolve },
        uiNotificationService,
        uiDialogService: { hide: jest.fn() },
      },
    } as unknown as AppTypes.ServicesManager;
    const attempt = (saveKey: string | undefined, getReport) =>
      createReportAsync({ servicesManager, saveKey, getReport });
    return {
      attempt,
      errors: () => [...onScreen.values()],
      show: uiNotificationService.show,
      hide: uiNotificationService.hide,
      fail: async (saveKey: string | undefined, message: string) => {
        const error = new Error(message);
        await expect(attempt(saveKey, () => Promise.reject(error))).rejects.toBe(error);
      },
      succeed: (saveKey?: string) =>
        expect(attempt(saveKey, () => store(report))).resolves.toEqual(['saved']),
    };
  }

  it('goes with the next one or once the object is stored, and those of other saves stay', async () => {
    const { errors, fail, hide, succeed } = viewer();
    const others = ['another object', 'another format', 'no name', 'no name again'];
    await fail('SEG b', others[0]);
    await fail('RTSTRUCT a', others[1]);
    await fail(undefined, others[2]);
    await fail(undefined, others[3]);
    await fail('SEG a', 'first try');
    expect(hide).not.toHaveBeenCalled();

    await fail('SEG a', 'second try');
    expect(errors()).toEqual([...others, 'second try']);

    await succeed();
    expect(errors()).toEqual([...others, 'second try']);
    await succeed('SEG a');
    expect(errors()).toEqual(others);
    expect(hide).toHaveBeenCalledTimes(2);

    // Nothing is hidden twice, and a later failure is shown as usual.
    await succeed('SEG a');
    expect(hide).toHaveBeenCalledTimes(2);
    await fail('SEG a', 'after the save');
    expect(errors()).toEqual([...others, 'after the save']);
  });

  describe('of two that overlap', () => {
    /** The older attempt of `SEG a` ends after a newer one failed. An error of `SEG b` is there too. */
    async function overlap(reply: () => unknown) {
      const view = viewer();
      await view.fail('SEG b', 'unrelated');
      let answer: (result: unknown) => void;
      const slow = view.attempt('SEG a', () => new Promise(done => (answer = done)));
      await view.fail('SEG a', 'the newer one');
      answer(reply());
      await slow.catch(() => undefined);
      return view;
    }
    const stored = () => ({ kind: 'stored', instance: report });
    const refused = () => Promise.reject(new Error('the slow one'));

    it.each([
      ['is stored after all', stored, ['unrelated', 'the newer one']],
      ['fails too', refused, ['unrelated', 'the newer one', 'the slow one']],
    ])(
      'stays when the older one %s, and all go once a later one is stored',
      async (_, reply, after) => {
        const { errors, succeed } = await overlap(reply);
        expect(errors()).toEqual(after);

        await succeed('SEG a');
        expect(errors()).toEqual(['unrelated']);
      }
    );

    it('goes with the other one when a later one fails', async () => {
      const { errors, fail } = await overlap(refused);

      await fail('SEG a', 'a later one');
      expect(errors()).toEqual(['unrelated', 'a later one']);
    });
  });

  it('is hidden by its id, also 0, and never without one, which would close every notification', async () => {
    const { errors, fail, hide, show, succeed } = viewer(0);
    await fail('SEG a', 'has the id 0');
    await succeed('SEG a');
    expect(errors()).toEqual([]);
    expect(hide.mock.calls).toEqual([[0]]);

    // The end-to-end build shows nothing, and gives no id.
    for (const id of [undefined, null]) {
      show.mockReturnValueOnce(id);
      await fail('SEG a', 'not shown');
      await succeed('SEG a');
    }
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a download', async () => ({ kind: 'download' as const })],
    ['a copy', async () => ({ kind: 'copyToClipboard' as const })],
    ['a cancelled dialog', async () => undefined],
    [
      'a session that ended meanwhile',
      async () => {
        endDataSourceSession();
        return { kind: 'stored' as const, instance: report };
      },
    ],
  ])('stays after %s', async (_, getReport) => {
    const { attempt, errors, fail } = viewer();
    await fail('SEG a', 'not stored');

    await expect(attempt('SEG a', getReport)).resolves.toBeUndefined();

    expect(errors()).toEqual(['not stored']);
  });
});
