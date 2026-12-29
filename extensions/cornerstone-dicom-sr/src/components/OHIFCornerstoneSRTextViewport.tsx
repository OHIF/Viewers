import React, { useEffect } from 'react';
import { OHIFCornerstoneSRContainer } from './OHIFCornerstoneSRContainer';

/** The content tree of a report, as text. A report stored without content says so. */
function OHIFCornerstoneSRTextViewport(props: {
  displaySets: AppTypes.DisplaySet[];
  onViewportReady?: () => void;
}) {
  const { displaySets, onViewportReady } = props;
  const displaySet = displaySets[0];
  const instance = displaySet?.instance ?? displaySet?.instances?.[0];

  useEffect(() => {
    if (displaySet) {
      onViewportReady?.();
    }
  }, [displaySet, onViewportReady]);

  return (
    <div className="text-foreground relative flex h-full w-full flex-col overflow-auto p-4">
      <div>
        {instance?.ContentSequence ? (
          // The root level is always a container
          <OHIFCornerstoneSRContainer container={instance} />
        ) : (
          <div data-cy="sr-no-content">This report has no content.</div>
        )}
      </div>
    </div>
  );
}

export default OHIFCornerstoneSRTextViewport;
