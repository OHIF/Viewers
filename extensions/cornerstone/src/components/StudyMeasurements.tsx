import React from 'react';
import { useActiveViewportDisplaySets, utils } from '@ohif/core';

import { AccordionGroup } from './AccordionGroup';
import MeasurementsOrAdditionalFindings from './MeasurementsOrAdditionalFindings';
import StudySummaryWithActions from './StudySummaryWithActions';

const { MeasurementFilters } = utils;

/**
 * Groups measurements by study in order to allow display and saving by study
 * @param {Object} servicesManager
 */
export const groupByStudy = (items, grouping, childProps) => {
  const groups = new Map();
  const { activeStudyUID } = grouping;
  const { displaySetService } = childProps.servicesManager.services;

  const getItemStudyInstanceUID = item => {
    if (item.referenceStudyUID) {
      return item.referenceStudyUID;
    }
    const displaySet =
      item.displaySetInstanceUID &&
      displaySetService.getDisplaySetByUID(item.displaySetInstanceUID);
    return displaySet?.StudyInstanceUID ?? displaySet?.instances?.[0]?.StudyInstanceUID;
  };

  let firstSelected, firstGroup;

  for (const item of items) {
    const studyUID = getItemStudyInstanceUID(item);
    if (!studyUID) {
      continue;
    }
    if (!groups.has(studyUID)) {
      const items = [];
      const filter = MeasurementFilters.filterAnd(
        MeasurementFilters.filterMeasurementsByStudyUID(studyUID),
        grouping.filter
      );
      const group = {
        ...grouping,
        items,
        displayMeasurements: items,
        key: studyUID,
        isSelected: studyUID === activeStudyUID,
        StudyInstanceUID: studyUID,
        filter,
        measurementFilter: filter,
      };
      if (group.isSelected && !firstSelected) {
        firstSelected = group;
      }
      firstGroup ||= group;
      groups.set(studyUID, group);
    }
    if (!firstSelected && firstGroup) {
      firstGroup.isSelected = true;
    }
    const group = groups.get(studyUID);
    group.items.push(item);
  }

  return groups;
};

export function StudyMeasurements(props): React.ReactNode {
  const { items, grouping = {}, children } = props;

  const activeDisplaySets = useActiveViewportDisplaySets();
  const activeStudyUID = activeDisplaySets?.[0]?.StudyInstanceUID;

  return (
    <AccordionGroup
      grouping={{
        name: 'groupByStudy',
        groupingFunction: groupByStudy,
        activeStudyUID,
        ...grouping,
      }}
      items={items}
      value={[activeStudyUID]}
      sourceChildren={children}
    >
      <AccordionGroup.Trigger>
        <StudySummaryWithActions />
      </AccordionGroup.Trigger>
      <MeasurementsOrAdditionalFindings activeStudyUID={activeStudyUID} />
    </AccordionGroup>
  );
}

export default StudyMeasurements;
