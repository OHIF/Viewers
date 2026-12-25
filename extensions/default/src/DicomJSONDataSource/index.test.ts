import OHIF from '@ohif/core';
import { createDicomJSONApi } from './index';
import { fetchConfigJson, resolveConfigFetchPolicy } from '../utils/secureConfigFetch';

jest.mock('../utils/secureConfigFetch', () => ({
  resolveConfigFetchPolicy: jest.fn(),
  fetchConfigJson: jest.fn(),
}));

const metadataProvider = OHIF.classes.MetadataProvider;

let studyCount = 0;

/** Loads one series made of the given instance URLs and returns its image ids. */
async function getImageIds(urls, NumberOfFrames) {
  const StudyInstanceUID = `1.2.${++studyCount}`;
  const SeriesInstanceUID = `${StudyInstanceUID}.1`;
  const metadata = {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID: `${SeriesInstanceUID}.1`,
    NumberOfFrames,
  };
  const instances = urls.map(url => ({ metadata, url }));

  (resolveConfigFetchPolicy as jest.Mock).mockReturnValue({ normalizedUrl: StudyInstanceUID });
  (fetchConfigJson as jest.Mock).mockResolvedValue({
    studies: [{ StudyInstanceUID, series: [{ SeriesInstanceUID, instances }] }],
  });

  const dataSource = createDicomJSONApi({}, { services: {} });
  await dataSource.initialize({ query: new URLSearchParams(), url: 'https://host/study.json' });

  return dataSource.getImageIdsForDisplaySet({
    StudyInstanceUID,
    SeriesInstanceUID,
    images: [metadata],
  });
}

describe('DicomJSONDataSource getImageIdsForDisplaySet', () => {
  it('gives each frame of a multi-frame file its own image id', async () => {
    const imageIds = await getImageIds(['dicomweb:https://host/a.dcm'], 3);

    expect(imageIds).toEqual([
      'dicomweb:https://host/a.dcm?frame=1',
      'dicomweb:https://host/a.dcm?frame=2',
      'dicomweb:https://host/a.dcm?frame=3',
    ]);
    expect(
      imageIds.map(imageId => Number(metadataProvider.getUIDsFromImageID(imageId).frameNumber))
    ).toEqual([1, 2, 3]);
  });

  it('keeps the query of a signed URL before the frame number', async () => {
    expect(await getImageIds(['dicomweb:https://host/b.dcm?sig=x'], 2)).toEqual([
      'dicomweb:https://host/b.dcm?sig=x&frame=1',
      'dicomweb:https://host/b.dcm?sig=x&frame=2',
    ]);
  });

  it('replaces the frameNumber of a WADO URL', async () => {
    const wadoUrl = 'dicomweb:https://host/wado?requestType=WADO&objectUID=1';
    const imageIds = await getImageIds([`${wadoUrl}&frameNumber=1`], 2);

    expect(imageIds).toEqual([`${wadoUrl}&frame=1`, `${wadoUrl}&frame=2`]);
    expect(
      imageIds.map(imageId => Number(metadataProvider.getUIDsFromImageID(imageId).frameNumber))
    ).toEqual([1, 2]);
  });

  it('keeps the frameNumber of any other URL, so that its metadata is found', async () => {
    const url = 'dicomweb:https://host/f.dcm?token=x&frameNumber=1';
    const imageIds = await getImageIds([url], 2);

    expect(imageIds).toEqual([`${url}&frame=1`, `${url}&frame=2`]);
    imageIds.forEach(id => expect(metadataProvider.getUIDsFromImageID(id)).toBeDefined());
  });

  it('leaves URLs that already point to a frame unchanged', async () => {
    const urls = ['dicomweb:https://host/c.dcm?frame=1', 'dicomweb:https://host/c.dcm?frame=2'];

    expect(await getImageIds(urls, 2)).toEqual(urls);
    expect(await getImageIds(['dicomweb:https://host/d.dcm?frame=2'], 1)).toEqual([
      'dicomweb:https://host/d.dcm?frame=2',
    ]);
  });

  it('adds no frame number to a single-frame file or a WADO-RS URL', async () => {
    const wadorsUrl = 'wadors:https://host/studies/1/series/2/instances/3/frames/1';

    expect(await getImageIds(['dicomweb:https://host/e.dcm'], 1)).toEqual([
      'dicomweb:https://host/e.dcm',
    ]);
    expect(await getImageIds([wadorsUrl], 2)).toEqual([wadorsUrl, wadorsUrl]);
  });
});
