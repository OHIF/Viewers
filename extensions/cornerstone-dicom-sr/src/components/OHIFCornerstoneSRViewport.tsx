import React from 'react';

import OHIFCornerstoneSRMeasurementViewport from './OHIFCornerstoneSRMeasurementViewport';
import OHIFCornerstoneSRTextViewport from './OHIFCornerstoneSRTextViewport';

function OHIFCornerstoneSRViewport(props: withAppTypes) {
  const { displaySets } = props;
  const { isImagingMeasurementReport } = displaySets[0];

  if (isImagingMeasurementReport) {
    return (
      <OHIFCornerstoneSRMeasurementViewport
        key={displaySets[0].instance.SOPInstanceUID}
        {...props}
      />
    );
  }

  return <OHIFCornerstoneSRTextViewport {...props}></OHIFCornerstoneSRTextViewport>;
}



export default OHIFCornerstoneSRViewport;
