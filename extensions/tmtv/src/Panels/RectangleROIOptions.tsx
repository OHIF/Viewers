import React, { useReducer } from 'react';
import { useAssignedPet, usePetUnit } from './useAssignedPet';
import type { PetUnit } from '../utils/petVolume';
import { Button } from '@ohif/ui-next';
import ROIThresholdConfiguration, {
  ROI_STAT,
} from './PanelROIThresholdSegmentation/ROIThresholdConfiguration';
import { useSystem } from '@ohif/core';
import { useActiveViewportSegmentationRepresentations } from '@ohif/extension-cornerstone';
import { useTranslation } from 'react-i18next';

const LOWER_CT_THRESHOLD_DEFAULT = -1024;
const UPPER_CT_THRESHOLD_DEFAULT = 1024;
const LOWER_PT_THRESHOLD_DEFAULT = 2.5;
const UPPER_PT_THRESHOLD_DEFAULT = 100;
const WEIGHT_DEFAULT = 0.41; // a default weight for suv max often used in the literature
const DEFAULT_STRATEGY = ROI_STAT;

function reducer(state, action) {
  const { payload } = action;
  const { strategy, ctLower, ctUpper, ptLower, ptUpper, weight } = payload;

  switch (action.type) {
    case 'setStrategy':
      return {
        ...state,
        strategy,
      };
    case 'setThreshold':
      return {
        ...state,
        ctLower: ctLower ?? state.ctLower,
        ctUpper: ctUpper ?? state.ctUpper,
        ptLower: ptLower ?? state.ptLower,
        ptUpper: ptUpper ?? state.ptUpper,
      };
    case 'setWeight':
      return {
        ...state,
        weight,
      };
    default:
      return state;
  }
}

/**
 * The options of the rectangle threshold: the strategy and its ranges, and
 * Run, which fills the selected segment of the segmentation that the active
 * pane edits.
 */
function RectangleROIOptions() {
  const pet = useAssignedPet();
  const unit = usePetUnit(pet);
  return pet ? (
    <ThresholdOptions
      key={pet.displaySetInstanceUID + '-' + unit}
      unit={unit}
    />
  ) : null;
}

function ThresholdOptions({ unit }: { unit: PetUnit }) {
  const { commandsManager } = useSystem();
  const { segmentationsWithRepresentations, activeSegmentationId } =
    useActiveViewportSegmentationRepresentations();
  const activeSegmentation = segmentationsWithRepresentations.find(
    ({ segmentation }) => segmentation.segmentationId === activeSegmentationId
  )?.segmentation;
  const { t } = useTranslation('ROIThresholdConfiguration');

  const runCommand = (commandName, commandOptions = {}) => {
    return commandsManager.runCommand(commandName, commandOptions);
  };

  const [config, dispatch] = useReducer(reducer, {
    strategy: DEFAULT_STRATEGY,
    ctLower: LOWER_CT_THRESHOLD_DEFAULT,
    ctUpper: UPPER_CT_THRESHOLD_DEFAULT,
    ptUnit: unit,
    ptLower: unit === 'SUV' ? LOWER_PT_THRESHOLD_DEFAULT : '',
    ptUpper: unit === 'SUV' ? UPPER_PT_THRESHOLD_DEFAULT : '',
    weight: WEIGHT_DEFAULT,
  });

  const handleROIThresholding = () => {
    if (!activeSegmentation) {
      return;
    }

    runCommand('thresholdSegmentationByRectangleROITool', {
      segmentationId: activeSegmentation.segmentationId,
      config,
      segmentIndex: activeSegmentation.activeSegmentIndex ?? 1,
    });
  };

  return (
    <div className="invisible-scrollbar mb-1 flex flex-col overflow-y-auto overflow-x-hidden">
      <ROIThresholdConfiguration
        config={config}
        dispatch={dispatch}
        runCommand={runCommand}
      />
      {activeSegmentation && (
        <Button
          variant="default"
          className="my-3 mr-auto w-20"
          dataCY="apply-rectangle-threshold"
          onClick={handleROIThresholding}
        >
          {t('Run')}
        </Button>
      )}
    </div>
  );
}

export default RectangleROIOptions;
