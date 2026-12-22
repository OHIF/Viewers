import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';
import { getEnabledElement } from '@cornerstonejs/core';
import type { Types as csTypes } from '@cornerstonejs/core';
import { useSystem } from '@ohif/core';
import { useTranslation } from 'react-i18next';

import { useUltrasoundSettings } from '../useUltrasoundSettings';
import { getShowPercentage, subscribeToShowPercentage } from '../PleuraBlinePercentage';
import { subscribeToPleuraBLineChanges } from '../subscribeToPleuraBLineChanges';
import { isImageListViewport } from '../types';

import {
  /* Layout */
  PanelSection,
  ScrollArea,
  /* Controls */
  Label,
  Button,
  Icons,
  Switch,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  Tabs,
  TabsList,
  TabsTrigger,
  Separator,
} from '@ohif/ui-next';

type AnnotatedFrame = {
  imageId: string;
  index: number;
  frame: number;
  pleura: number;
  bLine: number;
};

/**
 * A side panel that drives the ultrasound annotation workflow.
 * It provides controls for managing annotations, toggling display options,
 * and downloading annotations as JSON.
 * @returns The USAnnotationPanel component
 */
export default function USAnnotationPanel() {
  const { t } = useTranslation('USAnnotationPanel');
  const { servicesManager, commandsManager } = useSystem();

  /** ──────────────────────────────────────────────────────
   * Local state – purely UI related (no business logic).   */

  const { viewportGridService, cornerstoneViewportService, measurementService } =
    servicesManager.services as AppTypes.Services;

  const { annotationType, depthGuide, showOverlay } = useUltrasoundSettings();
  const showPleuraPct = useSyncExternalStore(subscribeToShowPercentage, getShowPercentage);
  const [annotatedFrames, setAnnotatedFrames] = useState<AnnotatedFrame[]>([]);

  /**
   * Switches the active annotation type (pleura or B-line)
   * @param type - The annotation type to switch to
   */
  const switchAnnotation = (type: string) => {
    commandsManager.runCommand('switchUSAnnotation', { annotationType: type });
  };

  /**
   * Deletes the last annotation of the specified type
   * @param type - The annotation type to delete
   */
  const deleteLast = (type: string) => {
    commandsManager.runCommand('deleteLastAnnotation', { annotationType: type });
    updateAnnotatedFrames();
  };

  /**
   * Sets the depth guide display state
   * @param value - Boolean indicating whether to show the depth guide
   */
  const setDepthGuideCommand = (value: boolean) => {
    commandsManager.runCommand('setDepthGuide', { value });
  };
  /**
   * Sets whether to show the pleura percentage in the viewport overlay
   * @param value - Boolean indicating whether to show the percentage
   */
  const setShowPleuraPercentageCommand = (value: boolean) => {
    commandsManager.runCommand('setShowPleuraPercentage', { value });
  };
  /**
   * Sets whether to show the fan overlay in the viewport
   * @param value - Boolean indicating whether to show the overlay
   */
  const setShowOverlayCommand = (value: boolean) => {
    commandsManager.runCommand('setDisplayFanAnnotation', { value });
  };
  const downloadJSON = () => {
    commandsManager.runCommand('downloadJSON');
  };
  /**
   * Handles clicking on a row in the annotated frames table
   * Shows the image of the selected frame in the active viewport
   * @param item - The annotated frame item that was clicked
   */
  const handleRowClick = (item: AnnotatedFrame) => {
    const activeViewportId = viewportGridService.getActiveViewportId();
    const viewport = cornerstoneViewportService.getCornerstoneViewport(activeViewportId);
    const viewReference = { referencedImageId: item.imageId } as csTypes.ViewReference;
    if (viewport?.isReferenceViewable(viewReference, { withNavigation: true })) {
      viewport.setViewReference(viewReference);
    }
  };

  /**
   * Render helpers so the JSX doesn’t become spaghetti.     */
  const renderWorkflowToggles = () => (
    <PanelSection.Content>
      <div className="text-foreground space-y-3 p-2 text-sm">
        <div className="flex items-center">
          <Switch
            id="depth-guide-switch"
            data-cy="us-annotation-depth-guide"
            className="mr-3"
            checked={depthGuide}
            onCheckedChange={() => setDepthGuideCommand(!depthGuide)}
          />
          <label
            htmlFor="depth-guide-switch"
            className="cursor-pointer"
            onClick={() => setDepthGuideCommand(!depthGuide)}
          >
            {t('Depth guide toggle')}
          </label>
        </div>

        <div className="flex items-center">
          <Switch
            id="pleura-percentage-switch"
            data-cy="us-annotation-show-percentage"
            className="mr-3"
            checked={showPleuraPct}
            onCheckedChange={() => setShowPleuraPercentageCommand(!showPleuraPct)}
          />
          <label
            htmlFor="pleura-percentage-switch"
            className="cursor-pointer"
            onClick={() => setShowPleuraPercentageCommand(!showPleuraPct)}
          >
            {t('Show pleura percentage')}
          </label>
        </div>
      </div>
    </PanelSection.Content>
  );

  const renderSectorAnnotations = () => (
    <PanelSection.Content>
      <div className="flex flex-col gap-4 p-2">
        <Label>{t('Sector Annotations')}</Label>
        <div className="flex items-center gap-2">
          <Tabs value={annotationType} onValueChange={newValue => switchAnnotation(newValue)}>
            <TabsList>
              <TabsTrigger
                value={UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.PLEURA}
                data-cy="us-annotation-pleura-line"
              >
                <Icons.Plus /> {t('Pleura line')}
              </TabsTrigger>
              <TabsTrigger
                value={UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE}
                data-cy="us-annotation-b-line"
              >
                <Icons.Plus /> {t('B-line')}
              </TabsTrigger>
              <Separator orientation="vertical" />
              <Separator orientation="vertical" />
            </TabsList>
          </Tabs>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="ml-auto">
                <Icons.More />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                onClick={() =>
                  deleteLast(UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE)
                }
              >
                <Icons.Delete className="text-foreground" />
                <span className="pl-2">{t('B-line annotation')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  deleteLast(UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.PLEURA)
                }
              >
                <Icons.Delete className="text-foreground" />
                <span className="pl-2">{t('Pleura annotation')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <Switch
            id="show-overlay-switch"
            data-cy="us-annotation-show-overlay"
            checked={showOverlay}
            onCheckedChange={() => setShowOverlayCommand(!showOverlay)}
          />
          <label htmlFor="show-overlay-switch" className="text-muted-foreground cursor-pointer">
            {t('Show Overlay')}
          </label>
        </div>

        {/* Divider */}
        <hr className="border-input/50 border-t" />
      </div>
    </PanelSection.Content>
  );

  const renderAnnotatedFrames = () => (
    <ScrollArea className="h-full">
      <PanelSection.Content>
        <div className="mb-4 flex items-center justify-between">
          <Button
            variant="ghost"
            data-cy="us-annotation-download-json"
            onClick={() => downloadJSON()}
          >
            <Icons.Download className="h-5 w-5" />
            <span>{t('JSON')}</span>
          </Button>
          <Button variant="ghost" onClick={() => setShowOverlayCommand(!showOverlay)}>
            {showOverlay ? <Icons.Hide className="h-5 w-5" /> : <Icons.Show className="h-5 w-5" />}
          </Button>
        </div>
        <div className="w-full overflow-hidden">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-muted-foreground border-input/50 border-b">
                <th></th>
                <th className="py-2 px-2 text-left font-normal">{t('Frame')}</th>
                <th className="py-2 px-2 text-center font-normal">{t('Pleura lines')}</th>
                <th className="py-2 px-2 text-center font-normal">{t('B-lines')}</th>
              </tr>
            </thead>
            <tbody>
              {annotatedFrames.map(item => (
                <tr
                  key={item.imageId}
                  className="border-input/50 cursor-pointer border-b hover:bg-cyan-800/30"
                  data-cy="us-annotation-frame-row"
                  onClick={() => handleRowClick(item)}
                >
                  <td className="py-2 px-2">{item.index}</td>
                  <td className="py-2 px-2">{item.frame + 1}</td>
                  <td className="py-2 px-2 text-center">{item.pleura}</td>
                  <td className="py-2 px-2 text-center">{item.bLine}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PanelSection.Content>
    </ScrollArea>
  );

  const updateAnnotatedFrames = useCallback(() => {
    const activeViewportId = viewportGridService.getActiveViewportId();
    const viewport = cornerstoneViewportService.getCornerstoneViewport(activeViewportId);

    // MEASUREMENT_REMOVED can arrive while the viewport is being torn down, and
    // a viewport or grid event while it is being made: there is nothing to
    // count until its element is enabled, and once it is gone.
    if (!isImageListViewport(viewport) || !getEnabledElement(viewport.element)) {
      setAnnotatedFrames([]);
      return;
    }
    const imageIds = new Set(viewport.getImageIds());
    const mapping = UltrasoundPleuraBLineTool.countAnnotations(viewport.element, id =>
      imageIds.has(id)
    );
    if (!mapping) {
      setAnnotatedFrames([]);
      return;
    }
    const keys = Array.from(mapping.keys());
    const updatedFrames = keys.map((key, index) => {
      const { pleura, bLine, frame } = mapping.get(key) || { pleura: 0, bLine: 0, frame: 0 };
      return { imageId: key, index: index + 1, frame, pleura, bLine };
    });
    setAnnotatedFrames(updatedFrames);
  }, [viewportGridService, cornerstoneViewportService]);

  useEffect(() => {
    // The pleura lines and B-lines that the active viewport shows: drawn,
    // edited, removed, restored by an undo or a redo, or hidden by their eye.
    const unsubscribeFromLines = subscribeToPleuraBLineChanges(updateAnnotatedFrames);
    updateAnnotatedFrames();

    const subscriptions = [
      // Deleting one measurement and deleting them all are separate events, and
      // clearing is also what runs on mode exit - so both have to be handled or the
      // frame table keeps counting annotations that are gone.
      measurementService.subscribe(measurementService.EVENTS.MEASUREMENT_REMOVED, () => {
        updateAnnotatedFrames();
      }),
      measurementService.subscribe(measurementService.EVENTS.MEASUREMENTS_CLEARED, () => {
        updateAnnotatedFrames();
      }),
      // A viewport counts the lines of the display set it shows, so the table
      // follows another display set in the active viewport, and another
      // active viewport.
      cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
        () => {
          updateAnnotatedFrames();
        }
      ),
      viewportGridService.subscribe(viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, () => {
        updateAnnotatedFrames();
      }),
    ];

    return () => {
      unsubscribeFromLines();
      subscriptions.forEach(({ unsubscribe }) => unsubscribe());
    };
  }, [cornerstoneViewportService, measurementService, updateAnnotatedFrames, viewportGridService]);

  /**
   * ──────────────────────────────────────────────────────
   *  🖼  Final Render                                      */
  return (
    <div
      data-cy="us-annotation-panel"
      className="text-foreground bg-background h-full"
      style={{ minWidth: 240, maxWidth: 480, width: '100%' }}
    >
      {/* Workflow */}
      <PanelSection>
        <PanelSection.Header>{t('Workflow')}</PanelSection.Header>
        {renderWorkflowToggles()}
      </PanelSection>

      {/* Annotations */}
      <PanelSection>
        <PanelSection.Header>{t('Annotations')}</PanelSection.Header>
        {renderSectorAnnotations()}
      </PanelSection>

      {/* Annotated frames */}
      <PanelSection className="flex-1">
        <PanelSection.Header>{t('Annotated Frames')}</PanelSection.Header>
        {renderAnnotatedFrames()}
      </PanelSection>
    </div>
  );
}
