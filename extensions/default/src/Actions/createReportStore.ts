import { DicomMetadataStore, utils } from '@ohif/core';
import { checkDataSourceSession, dataSourceSignal } from '../dataSourceSession';
import { datasetToDicomBlob, setNonEnumerableInstanceProperty } from '../utils/dicomWriter';
import { registerNaturalizedDatasetsForLocalWadouri } from '../utils/registerNaturalizedDatasetForLocalWadouri';
import { registerStoredInstanceImageId } from '../utils/registerStoredInstanceImageId';

type Report = {
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  SOPInstanceUID: string;
};

export type ReportResult =
  | { kind: 'stored'; instance: Report }
  | { kind: 'download' | 'copyToClipboard' };

type Destination = {
  dataSource: string;
  defaultFileName?: string;
  defaultContentType?: string;
};

/** Keep local exports separate from the catalog of confirmed DICOM instances. */
export function createReportStore(
  extensionManager: Pick<AppTypes.ExtensionManager, 'getDataSources'>,
  { dataSource, defaultFileName, defaultContentType }: Destination
) {
  const signal = dataSourceSignal();
  const download = dataSource === 'download' || dataSource === 'dicomlocal';
  const clipboard = dataSource === 'copyToClipboard';
  const source =
    download || clipboard ? undefined : extensionManager.getDataSources(dataSource)?.[0];
  if (!download && !clipboard && !source?.store?.dicom) {
    return null;
  }

  return async (
    dicom: Report | Report[],
    { dicomDict }: { dicomDict?: unknown } = {}
  ): Promise<ReportResult> => {
    checkDataSourceSession(signal);
    const instances = Array.isArray(dicom) ? dicom : [dicom];
    if (instances.length !== 1) {
      throw new Error('A report must contain exactly one DICOM instance.');
    }
    const [instance] = instances;
    if (download || clipboard) {
      const blob = datasetToDicomBlob(instance);
      if (download) {
        utils.downloadBlob(blob, { filename: defaultFileName || 'dicom.dcm' });
        return { kind: 'download' };
      }
      const type = defaultContentType || 'application/dicom';
      await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
      return { kind: 'copyToClipboard' };
    }

    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = instance;
    if (!StudyInstanceUID || !SeriesInstanceUID || !SOPInstanceUID) {
      throw new Error('The report has no study, series or SOP instance identifier.');
    }

    const receipt = await source.store.dicom(instance, null, dicomDict);
    checkDataSourceSession(signal);
    if (receipt?.SOPInstanceUID !== SOPInstanceUID) {
      throw new Error('The data source did not confirm the requested SOP instance.');
    }

    // Registration emits synchronous catalog events. Only publish a confirmed
    // instance, and make its bytes and predecessor identity available first.
    registerNaturalizedDatasetsForLocalWadouri([instance]);
    const wadoRoot = source.getConfig?.()?.wadoRoot;
    if (wadoRoot) {
      setNonEnumerableInstanceProperty(instance, 'wadoRoot', wadoRoot);
    }
    registerStoredInstanceImageId(instance, source);
    source.deleteStudyMetadataPromise?.(StudyInstanceUID);
    DicomMetadataStore.addInstances([instance], true);
    return { kind: 'stored', instance };
  };
}
