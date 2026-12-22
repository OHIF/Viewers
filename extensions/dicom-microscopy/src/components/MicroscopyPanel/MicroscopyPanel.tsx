import React, { useEffect, useState } from 'react';
import { useSystem } from '@ohif/core';
import { DataRow, useViewportGrid } from '@ohif/ui-next';
import { EVENTS } from '../../services/MicroscopyService';

const formatArea = area => {
  let mult = 1;
  let unit = 'mm';
  if (area > 1000000) {
    unit = 'm';
    mult = 1 / 1000000;
  } else if (area < 1) {
    unit = 'μm';
    mult = 1000000;
  }
  return `${(area * mult).toFixed(2)} ${unit}²`;
};

const formatLength = (length, unit) => {
  let mult = 1;
  if (unit == 'km' || (!unit && length > 1000000)) {
    unit = 'km';
    mult = 1 / 1000000;
  } else if (unit == 'm' || (!unit && length > 1000)) {
    unit = 'm';
    mult = 1 / 1000;
  } else if (unit == 'μm' || (!unit && length < 1)) {
    unit = 'μm';
    mult = 1000;
  } else if (unit && unit != 'mm') {
    throw new Error(`Unknown length unit ${unit}`);
  } else {
    unit = 'mm';
  }
  return `${(length * mult).toFixed(2)} ${unit}`;
};

export default function MicroscopyPanel() {
  const [{ activeViewportId, viewports }] = useViewportGrid();
  const source = viewports.get(activeViewportId)?.assignment?.source;
  return source ? (
    <SlideAnnotations key={source} viewportId={activeViewportId} displaySetId={source} />
  ) : null;
}

function readAnnotations(service: AppTypes.MicroscopyService, displaySetId: string) {
  return {
    roiAnnotations: service.getAnnotationsForDisplaySet(displaySetId),
    selectedAnnotation: service.getSelectedAnnotation(),
  };
}

function SlideAnnotations({
  viewportId,
  displaySetId,
}: {
  viewportId: string;
  displaySetId: string;
}) {
  const { commandsManager, servicesManager } = useSystem();
  const { microscopyService } = servicesManager.services;
  const [{ roiAnnotations, selectedAnnotation }, setAnnotations] = useState(() =>
    readAnnotations(microscopyService, displaySetId)
  );

  useEffect(() => {
    const update = () => setAnnotations(readAnnotations(microscopyService, displaySetId));
    const subscriptions = [
      EVENTS.ANNOTATION_UPDATED,
      EVENTS.ANNOTATION_SELECTED,
      EVENTS.ANNOTATION_REMOVED,
    ].map(event => microscopyService.subscribe(event, update));
    return () => subscriptions.forEach(subscription => subscription.unsubscribe());
  }, [microscopyService, displaySetId]);

  const onMeasurementItemClickHandler = ({ uid }: { uid: string }) => {
    const roiAnnotation = microscopyService.getAnnotation(uid);
    microscopyService.selectAnnotation(roiAnnotation);
    microscopyService.focusAnnotation(roiAnnotation, viewportId);
  };

  /**
   * Handler for "Edit" action of an annotation item
   * @param param0
   */
  const onMeasurementItemEditHandler = ({ uid }: { uid: string; isActive: boolean }) => {
    commandsManager.runCommand('setLabel', { uid }, 'MICROSCOPY');
  };

  const onMeasurementDeleteHandler = ({ uid }: { uid: string; isActive: boolean }) => {
    const roiAnnotation = microscopyService.getAnnotation(uid);
    microscopyService.removeAnnotation(roiAnnotation);
  };

  // Convert ROI annotations managed by microscopyService into our
  // own format for display
  const data = roiAnnotations.map((roiAnnotation, index) => {
    const label = roiAnnotation.getDetailedLabel();
    const area = roiAnnotation.getArea();
    const length = roiAnnotation.getLength();
    const shortAxisLength = roiAnnotation.roiGraphic.properties.shortAxisLength;
    const isSelected: boolean = selectedAnnotation === roiAnnotation;

    // other events
    const { uid } = roiAnnotation;

    // display text
    const displayText = [];

    if (area !== undefined) {
      displayText.push(formatArea(area));
    } else if (length !== undefined) {
      displayText.push(
        shortAxisLength
          ? `${formatLength(length, 'μm')} x ${formatLength(shortAxisLength, 'μm')}`
          : `${formatLength(length, 'μm')}`
      );
    }

    // convert to measurementItem format compatible with <MeasurementTable /> component
    return {
      uid,
      index,
      label,
      isActive: isSelected,
      displayText,
      roiAnnotation,
    };
  });

  return (
    <>
      <div
        className="ohif-scrollbar overflow-y-auto overflow-x-hidden"
        data-cy={'measurements-panel'}
      >
        <div className="flex flex-col">
          {data.map(item => (
            <DataRow
              key={item.uid}
              number={item.index + 1}
              title={item.label}
              isSelected={item.isActive}
              onSelect={() => onMeasurementItemClickHandler({ uid: item.uid })}
              details={{
                primary: item.displayText,
                secondary: [],
              }}
              isVisible={true}
              onToggleVisibility={() => {}}
              isLocked={item.roiAnnotation.readOnly}
              onToggleLocked={() => {}}
              onRename={() =>
                onMeasurementItemEditHandler({ uid: item.uid, isActive: item.isActive })
              }
              onDelete={() =>
                onMeasurementDeleteHandler({ uid: item.uid, isActive: item.isActive })
              }
              onColor={() => {}}
              disableEditing={item.roiAnnotation.readOnly}
            />
          ))}
        </div>
      </div>
    </>
  );
}
