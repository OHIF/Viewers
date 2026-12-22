import React, { useEffect } from 'react';
import {
  IconPresentationProvider,
  Popover,
  PopoverAnchor,
  PopoverContent,
  SegmentationTable,
  ToolSettings,
} from '@ohif/ui-next';
import { useActiveViewportSegmentationRepresentations } from '../hooks/useActiveViewportSegmentationRepresentations';
import { useActiveToolOptions, useCustomization, useSystem } from '@ohif/core';
import { Enums as csToolsEnums } from '@cornerstonejs/tools';
import { Toolbar, useUIStateStore } from '@ohif/extension-default';
import SegmentationUtilityButton from '../components/SegmentationUtilityButton';
import { SegmentationRecordStatus } from '../components/SegmentationRecordStatus';
import {
  hasExportableLabelMapData,
  hasExportableContourData,
} from '../utils/segmentationExportUtils';

type PanelSegmentationProps = {
  children?: React.ReactNode;

  // The representation types for this segmentation panel. Undefined means all types.
  // The first element is the primary type. Additional elements are secondary types.
  segmentationRepresentationTypes?: csToolsEnums.SegmentationRepresentations[];
} & withAppTypes;

/**
 * The segmentations of the active pane. Everything it shows comes from the
 * pane: Cornerstone's display list (eyes, locks, edit target, access) and the
 * pane's grid assignment (what it leaves out). A typed panel shows the pane's
 * edit target when it is of its type, else its first editable segmentation of
 * that type.
 */
export default function PanelSegmentation({
  children,
  segmentationRepresentationTypes,
}: PanelSegmentationProps) {
  const { commandsManager, servicesManager } = useSystem();
  const { displaySetService, viewportGridService, toolbarService } = servicesManager.services;
  const { activeViewportId } = viewportGridService.getState();

  const utilitiesSectionMap = {
    [csToolsEnums.SegmentationRepresentations.Labelmap]:
      toolbarService.sections.labelMapSegmentationUtilities,
    [csToolsEnums.SegmentationRepresentations.Contour]:
      toolbarService.sections.contourSegmentationUtilities,
  };

  const {
    segmentationsWithRepresentations,
    disabled,
    renderInactiveSegmentations,
    removedSegmentations,
  } = useActiveViewportSegmentationRepresentations();

  const ofType = segmentationRepresentationTypes
    ? segmentationsWithRepresentations.filter(({ representation }) =>
        segmentationRepresentationTypes.includes(representation.type)
      )
    : segmentationsWithRepresentations;
  const selected =
    ofType.find(({ representation }) => representation.active) ??
    ofType.find(({ segmentation }) => segmentation.editable) ??
    ofType[0];
  const selectedSegmentationIdForType = selected?.segmentation.segmentationId;

  const buttonSection = segmentationRepresentationTypes?.[0]
    ? utilitiesSectionMap[segmentationRepresentationTypes[0]]
    : undefined;

  const { activeToolOptions: activeUtilityOptions } = useActiveToolOptions({
    buttonSectionId: buttonSection,
  });

  const setUIState = useUIStateStore(store => store.setUIState);

  // useEffect for handling clicks on any of the non-active viewports.
  // The ViewportGrid stops the propagation of pointer/mouse events
  // for non-active viewports so the Popover below
  // is not closed when clicking on any of the non-active viewports.
  useEffect(() => {
    setUIState('activeSegmentationUtility', null);
    toolbarService.refreshToolbarState({ viewportId: activeViewportId });
  }, [activeViewportId, setUIState, toolbarService]);

  // The callback for handling clicks outside of the Popover and, the SegmentationUtilityButton
  // that triggered it to open. Clicks outside those components must close the Popover.
  // The Popover is made visible whenever the options associated with the
  // activeSegmentationUtility exist. Thus clearing the activeSegmentationUtility
  // clears the associated options and will keep the Popover closed.
  const handlePopoverOpenChange = (open: boolean) => {
    if (!open) {
      setUIState('activeSegmentationUtility', null);
      toolbarService.refreshToolbarState({ viewportId: activeViewportId });
    }
  };

  // Customizations are read through useCustomization rather than calling
  // customizationService.getCustomization during render. Modes register these in
  // onModeEnter, which can land after this panel has already mounted, and a
  // render-time getCustomization call gets memoized by the React Compiler on the
  // (stable) service reference - so it would serve the pre-registration default
  // for the life of the panel. useCustomization subscribes to the service's
  // change events instead. TMTV hit this twice: its 'expanded' tableMode stayed
  // stuck on the 'collapsed' default, and its create-labelmap-from-PT
  // onSegmentationAdd handler was ignored in favour of the default.
  const segmentationTableMode = useCustomization<'collapsed' | 'expanded'>(
    'panelSegmentation.tableMode'
  );
  const onSegmentationAdd = useCustomization<
    React.ComponentProps<typeof SegmentationTable>['onSegmentationAdd']
  >('panelSegmentation.onSegmentationAdd');
  const disableEditingCustomization = useCustomization('panelSegmentation.disableEditing');
  const showAddSegment = useCustomization<boolean>('panelSegmentation.showAddSegment');
  const CustomDropdownMenuContent = useCustomization(
    'panelSegmentation.customDropdownMenuContent'
  ) as React.ComponentType;
  const CustomSegmentStatisticsHeader = useCustomization(
    'panelSegmentation.customSegmentStatisticsHeader'
  ) as React.ComponentType;

  // The customization applies to the whole panel. Each row also respects
  // the access decision in the pane that supplied it.
  const disableEditing = !!disableEditingCustomization;

  const handlers = {
    onSegmentationClick: (segmentationId: string) => {
      commandsManager.run('setActiveSegmentation', { segmentationId });
    },
    onSegmentAdd: segmentationId => {
      commandsManager.run('setActiveSegmentation', { segmentationId });
      commandsManager.run('addSegment', { segmentationId });
    },
    onSegmentClick: (segmentationId, segmentIndex) => {
      commandsManager.run('setActiveSegmentAndCenter', { segmentationId, segmentIndex });
    },
    onSegmentEdit: (segmentationId, segmentIndex) => {
      commandsManager.run('editSegmentLabel', { segmentationId, segmentIndex });
    },
    onSegmentationEdit: segmentationId => {
      commandsManager.run('editSegmentationLabel', { segmentationId });
    },
    onSegmentColorClick: (segmentationId, segmentIndex) => {
      commandsManager.run('editSegmentColor', { segmentationId, segmentIndex });
    },
    onSegmentDelete: (segmentationId, segmentIndex) => {
      commandsManager.run('deleteSegment', { segmentationId, segmentIndex });
    },
    onSegmentCopy:
      segmentationRepresentationTypes?.[0] === csToolsEnums.SegmentationRepresentations.Contour
        ? (segmentationId, segmentIndex) => {
            commandsManager.run('copyContourSegment', {
              sourceSegmentInfo: { segmentationId, segmentIndex },
            });
          }
        : undefined,
    onToggleSegmentVisibility: (segmentationId, segmentIndex) => {
      commandsManager.run('toggleSegmentVisibility', { segmentationId, segmentIndex });
    },
    onToggleSegmentLock: (segmentationId, segmentIndex) => {
      commandsManager.run('toggleSegmentLock', { segmentationId, segmentIndex });
    },
    onToggleSegmentationRepresentationVisibility: segmentationId => {
      commandsManager.run('toggleSegmentationVisibility', { segmentationId });
    },
    onSegmentationDownload: segmentationId => {
      commandsManager.run('downloadSegmentation', { segmentationId });
    },
    setStyle: (segmentationId, type, key, value) => {
      commandsManager.run('setSegmentationStyle', { segmentationId, type, key, value });
    },
    toggleRenderInactiveSegmentations: () => {
      commandsManager.run('toggleRenderInactiveSegmentations');
    },
    onSegmentationRemoveFromViewport: segmentationId => {
      commandsManager.run('removeSegmentationFromViewport', { segmentationId });
    },
    onSegmentationDelete: segmentationId => {
      commandsManager.run('deleteSegmentation', { segmentationId });
    },
    setFillAlpha: ({ type }, value) => {
      commandsManager.run('setFillAlpha', { type, value });
    },
    setOutlineWidth: ({ type }, value) => {
      commandsManager.run('setOutlineWidth', { type, value });
    },
    setRenderFill: ({ type }, value) => {
      commandsManager.run('setRenderFill', { type, value });
    },
    setRenderFillInactive: ({ type }, value) => {
      commandsManager.run('setRenderFillInactive', { type, value });
    },
    setRenderOutline: ({ type }, value) => {
      commandsManager.run('setRenderOutline', { type, value });
    },
    setRenderOutlineInactive: ({ type }, value) => {
      commandsManager.run('setRenderOutlineInactive', { type, value });
    },
    setFillAlphaInactive: ({ type }: { type?: string }, value) => {
      commandsManager.run('setFillAlphaInactive', { type, value });
    },
  };

  // A segmentation is exportable if it has any labelmap or contour data.
  const exportOptions = segmentationsWithRepresentations.map(({ segmentation }) => {
    const { representationData, segmentationId } = segmentation;
    const { Labelmap, Contour } = representationData;
    if (!Labelmap && !Contour) {
      return { segmentationId, isExportable: true };
    }
    return {
      segmentationId,
      isExportable:
        hasExportableLabelMapData(Labelmap, displaySetService) || hasExportableContourData(Contour),
    };
  });

  const tableProps = {
    disabled,
    data: segmentationsWithRepresentations,
    mode: segmentationTableMode,
    title: `${segmentationRepresentationTypes?.[0] ? `${segmentationRepresentationTypes[0]} ` : ''}Segmentations`,
    exportOptions,
    disableEditing,
    onSegmentationAdd,
    showAddSegment,
    renderInactiveSegmentations,
    segmentationRepresentationTypes,
    selectedSegmentationIdForType,
    // Read by the segmentation menu (CustomDropdownMenuContent).
    removedSegmentations,
    ...handlers,
  } satisfies React.ComponentProps<typeof SegmentationTable>;

  const renderUtilitiesToolbar = () => {
    if (!buttonSection) {
      return null;
    }

    return (
      <IconPresentationProvider
        size="large"
        IconContainer={SegmentationUtilityButton}
      >
        <div className="flex flex-wrap gap-[3px] bg-transparent pb-[2px] pl-[8px] pt-[6px]">
          <Toolbar buttonSection={buttonSection} />
        </div>
      </IconPresentationProvider>
    );
  };

  const renderSegments = () => {
    return (
      <SegmentationTable.Segments>
        <SegmentationTable.SegmentStatistics.Header>
          <CustomSegmentStatisticsHeader />
        </SegmentationTable.SegmentStatistics.Header>
        <SegmentationTable.SegmentStatistics.Body />
      </SegmentationTable.Segments>
    );
  };

  // Render content based on mode
  const renderModeContent = () => {
    if (segmentationTableMode === 'collapsed') {
      return (
        <SegmentationTable.Collapsed>
          {renderUtilitiesToolbar()}
          <SegmentationTable.Collapsed.Header>
            <SegmentationTable.Collapsed.DropdownMenu>
              <CustomDropdownMenuContent />
            </SegmentationTable.Collapsed.DropdownMenu>
            <SegmentationTable.Collapsed.Selector />
            <SegmentationTable.Collapsed.Info />
          </SegmentationTable.Collapsed.Header>
          <SegmentationTable.Collapsed.Content>
            <SegmentationRecordStatus />
            <SegmentationTable.AddSegmentRow />
            {renderSegments()}
          </SegmentationTable.Collapsed.Content>
        </SegmentationTable.Collapsed>
      );
    }

    return (
      <>
        <SegmentationTable.Expanded>
          {renderUtilitiesToolbar()}
          <SegmentationTable.Expanded.Header>
            <SegmentationTable.Expanded.DropdownMenu>
              <CustomDropdownMenuContent />
            </SegmentationTable.Expanded.DropdownMenu>
            <SegmentationTable.Expanded.Label />
            <SegmentationTable.Expanded.Info />
          </SegmentationTable.Expanded.Header>

          <SegmentationTable.Expanded.Content>
            <SegmentationRecordStatus />
            <SegmentationTable.AddSegmentRow />
            {renderSegments()}
          </SegmentationTable.Expanded.Content>
        </SegmentationTable.Expanded>
      </>
    );
  };

  return (
    <Popover
      open={!!activeUtilityOptions}
      onOpenChange={handlePopoverOpenChange}
    >
      <PopoverAnchor>
        <SegmentationTable {...tableProps}>
          {children}
          <SegmentationTable.Config />
          <SegmentationTable.AddSegmentationRow />
          {renderModeContent()}
        </SegmentationTable>
      </PopoverAnchor>
      {activeUtilityOptions && (
        <PopoverContent
          side="left"
          align="start"
          className="w-auto"
        >
          <ToolSettings options={activeUtilityOptions} />
        </PopoverContent>
      )}
    </Popover>
  );
}
