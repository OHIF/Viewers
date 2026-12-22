import React, { useState } from 'react';
import { useRunCommand, useSystem } from '@ohif/core';
import { useActiveViewportSegmentationRepresentations } from '@ohif/extension-cornerstone';
import {
  Button,
  cn,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
} from '@ohif/ui-next';
import { Icons } from '@ohif/ui-next';
import { utilities as cstUtils, type Types as cstTypes } from '@cornerstonejs/tools';
import { useTranslation } from 'react-i18next';
import { hasOperandSegments } from '../utils/logicalContourOperation';

const { LogicalOperation } = cstUtils.contourSegmentation;
const options = [
  {
    value: 'merge',
    logicalOperation: LogicalOperation.Union,
    label: 'Merge',
    icon: 'actions-combine-merge',
    helperIcon: 'helper-combine-merge',
  },
  {
    value: 'intersect',
    logicalOperation: LogicalOperation.Intersect,
    label: 'Intersect',
    icon: 'actions-combine-intersect',
    helperIcon: 'helper-combine-intersect',
  },
  {
    value: 'subtract',
    logicalOperation: LogicalOperation.Subtract,
    label: 'Subtract',
    icon: 'actions-combine-subtract',
    helperIcon: 'helper-combine-subtract',
  },
];

// Shared component for segment selection
function SegmentSelector({
  label,
  value,
  onValueChange,
  segments,
  placeholder = 'Select a segment',
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  segments: cstTypes.Segment[];
  placeholder?: string;
}) {
  const { t } = useTranslation('SegmentationPanel');
  return (
    <div className="flex justify-between gap-6">
      <div>{label}</div>
      <Select
        key={`select-segment-${label}`}
        onValueChange={onValueChange}
        value={value}
      >
        <SelectTrigger
          className="overflow-hidden"
          data-cy={`logical-contour-segment-${label.toLowerCase()}-trigger`}
        >
          <SelectValue placeholder={t(placeholder)} />
        </SelectTrigger>
        <SelectContent>
          {segments.map(segment => (
            <SelectItem
              key={segment.segmentIndex}
              value={segment.segmentIndex.toString()}
            >
              {segment.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function LogicalContourOperationOptions() {
  const { servicesManager } = useSystem();
  const { segmentationService } = servicesManager.services;
  const { segmentationsWithRepresentations } = useActiveViewportSegmentationRepresentations();

  const activeRepresentation = segmentationsWithRepresentations?.find(
    ({ representation }) => representation?.active
  );

  const segmentation = activeRepresentation?.segmentation;
  if (!segmentation) {
    return null;
  }

  const { segmentationId, activeSegmentIndex, segments, editable } = segmentation;
  const nextSegmentIndex = segmentationService.getNextAvailableSegmentIndex(segmentationId);
  return (
    <OperationForm
      key={[segmentationId, activeSegmentIndex, nextSegmentIndex].join(':')}
      segmentationId={segmentationId}
      activeSegmentIndex={activeSegmentIndex}
      nextSegmentIndex={nextSegmentIndex}
      editable={editable}
      segments={Object.values(segments)}
    />
  );
}

function OperationForm({
  segmentationId,
  activeSegmentIndex,
  nextSegmentIndex,
  editable,
  segments,
}: {
  segmentationId: string;
  activeSegmentIndex?: number;
  nextSegmentIndex: number | undefined;
  editable: boolean;
  segments: cstTypes.Segment[];
}) {
  const { t } = useTranslation('SegmentationPanel');
  const [operation, setOperation] = useState(options[0]);
  const [segmentA, setSegmentA] = useState<string>(activeSegmentIndex?.toString() || '');
  const [segmentB, setSegmentB] = useState<string>('');
  const [createNewSegment, setCreateNewSegment] = useState<boolean>(false);
  const [newSegmentName, setNewSegmentName] = useState(
    nextSegmentIndex ? 'Segment ' + nextSegmentIndex : ''
  );
  const runCommand = useRunCommand();
  const canApplyOperation =
    editable &&
    hasOperandSegments(
      segmentA,
      segmentB,
      segments.map(segment => segment.segmentIndex)
    );

  const applyLogicalContourOperation = () => {
    if (!canApplyOperation) {
      return;
    }
    let resultSegmentIndex = segmentA;
    if (createNewSegment && nextSegmentIndex !== undefined) {
      const added = runCommand('addSegment', {
        segmentationId,
        config: {
          label: newSegmentName,
          segmentIndex: nextSegmentIndex,
        },
      });
      if (!added) {
        return;
      }
      resultSegmentIndex = added.toString();
    }
    runCommand('applyLogicalContourOperation', {
      segmentAInfo: {
        segmentationId,
        segmentIndex: parseInt(segmentA),
      },
      segmentBInfo: {
        segmentationId,
        segmentIndex: parseInt(segmentB),
      },
      resultSegmentInfo: {
        segmentationId,
        segmentIndex: parseInt(resultSegmentIndex),
      },
      logicalOperation: operation.logicalOperation,
    });
  };

  return (
    <div className="flex w-[245px] flex-col gap-4">
      <div className="flex items-start justify-between">
        <div className="flex w-auto flex-col items-center gap-2 text-base font-normal leading-none">
          <Tabs value={operation.value}>
            <TabsList className="inline-flex space-x-1">
              {options.map(option => {
                const { value, icon } = option;
                return (
                  <TabsTrigger
                    value={value}
                    key={`logical-contour-operation-${value}`}
                    onClick={() => setOperation(option)}
                    data-cy={`logical-contour-operation-${value}`}
                  >
                    <Icons.ByName name={icon}></Icons.ByName>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
          <div>{t(operation.label)}</div>
        </div>
        <div className="bg-muted flex h-[62px] w-[88px] items-center justify-center rounded-lg">
          <Icons.ByName name={operation.helperIcon}></Icons.ByName>
        </div>
      </div>
      <SegmentSelector
        label="A"
        value={segmentA}
        onValueChange={setSegmentA}
        segments={segments}
      />
      <SegmentSelector
        label="B"
        value={segmentB}
        onValueChange={setSegmentB}
        segments={segments}
      />
      <div className="flex justify-end pl-[34px]">
        <Button
          data-cy="apply-logical-contour-operation"
          className="border-primary/60 grow border"
          variant="ghost"
          disabled={!canApplyOperation}
          onClick={applyLogicalContourOperation}
        >
          {t(operation.label)}
        </Button>
      </div>
      <Separator className="bg-input mt-2 h-[1px]" />
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-start gap-2">
          <Switch
            id="logical-contour-operations-create-new-segment-switch"
            data-cy="logical-contour-create-new-segment-switch"
            disabled={nextSegmentIndex === undefined || !editable}
            onCheckedChange={setCreateNewSegment}
          ></Switch>
          <Label htmlFor="logical-contour-operations-create-new-segment-switch">
            {t('Create a new segment')}
          </Label>
        </div>
        <div className="pl-9">
          <Input
            className={cn(createNewSegment ? 'visible' : 'hidden')}
            disabled={!createNewSegment}
            id="logical-contour-operations-create-new-segment-input"
            type="text"
            placeholder={t('New segment name')}
            value={newSegmentName}
            onChange={e => setNewSegmentName(e.target.value)}
          />
        </div>
      </div>
    </div>
  );
}

export default LogicalContourOperationOptions;
