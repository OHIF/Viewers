import { utils } from '@ohif/core';

import { id } from '../id';

const SOPClassHandlerName = 'chart';

const CHART_MODALITY = 'CHT';

/** The private SOP class UID of chart data. */
export const ChartDataSOPClassUid = '1.9.451.13215.7.3.2.7.6.1';

const sopClassUids = [ChartDataSOPClassUid];

const getChartFields = (instance, sopClassUids) => {
  const { SOPInstanceUID, SeriesDescription, SeriesNumber, SOPClassUID } = instance;

  // The date/time of a display set is the date/time of the instance it shows,
  // chosen from all the attributes that instance carries.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  return {
    Modality: CHART_MODALITY,
    loading: false,
    isReconstructable: false,
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SeriesTime,
    SOPInstanceUID,
    SOPClassHandlerId: `${id}.sopClassHandlerModule.${SOPClassHandlerName}`,
    SOPClassUID,
    isDerivedDisplaySet: true,
    isLoaded: true,
    sopClassUids,
    instance,
  };
};

/** Select the active revision again after every update to the group. */
function extendChartDisplaySet(displaySet) {
  const { instances, activeSopInstanceUid } = displaySet;
  const active =
    instances.find(instance => instance.SOPInstanceUID === activeSopInstanceUid) ??
    instances[instances.length - 1];
  Object.assign(
    displaySet,
    getChartFields(active, [...new Set(instances.map(instance => instance.SOPClassUID))])
  );
}

const chartHandler = {
  name: SOPClassHandlerName,
  sopClassUids,
  handlerNames: ['chart'],
  extendDisplaySet: extendChartDisplaySet,
};

export { chartHandler };
