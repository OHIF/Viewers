import { annotation, UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';
import { Types as OhifTypes, utils } from '@ohif/core';
import { metaData, utilities } from '@cornerstonejs/core';
import type { Types as csTypes } from '@cornerstonejs/core';
import { notifyUltrasoundSettingsChanged } from './useUltrasoundSettings';
import { setShowPercentage } from './PleuraBlinePercentage';
import { isImageListViewport } from './types';

const { downloadBlob } = utils;

/** The fan of the pleura B-line tool's configuration, in the pixels of the image. */
type FanConfiguration = {
  center: csTypes.Point3;
  startAngle: number;
  endAngle: number;
  innerRadius: number;
  outerRadius: number;
};

/**
 * The pixel of an image that a world point is on, as [column, row]: the index
 * of the pixel whose centre is nearest, from the geometry of that image.
 */
function getPixelIndex(imageId: string, point: csTypes.Point3): [number, number] {
  const [column, row] = utilities.worldToImageCoords(imageId, point);
  // Image coordinates start at the corner of the first pixel, indices at its centre.
  return [Math.round(column - 0.5), Math.round(row - 0.5)];
}

/**
 * Creates and returns the commands module for ultrasound annotation
 * @param params - Extension parameters including servicesManager and commandsManager
 * @returns The commands module with actions and definitions
 */
function commandsModule({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams): OhifTypes.Extensions.CommandsModule {
  const { viewportGridService, toolGroupService, cornerstoneViewportService } =
    servicesManager.services as AppTypes.Services;

  const actions = {
    /**
     * Switches the active ultrasound annotation type
     * @param options - Object containing the annotationType to switch to
     */
    switchUSPleuraBLineAnnotation: ({ annotationType }) => {
      const activeViewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(activeViewportId);
      if (!toolGroup) {
        return;
      }
      const usAnnotation = toolGroup.getToolInstance(UltrasoundPleuraBLineTool.toolName);
      if (usAnnotation) {
        commandsManager.runCommand('setToolActive', {
          toolName: UltrasoundPleuraBLineTool.toolName,
        });
        usAnnotation.setActiveAnnotationType(annotationType);
        notifyUltrasoundSettingsChanged();
      }
    },
    /**
     * Convenience method to switch to pleura line annotation type
     */
    switchUSPleuraBLineAnnotationToPleuraLine: () => {
      actions.switchUSPleuraBLineAnnotation({
        annotationType: UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.PLEURA,
      });
    },
    /**
     * Convenience method to switch to B-line annotation type
     */
    switchUSPleuraBLineAnnotationToBLine: () => {
      actions.switchUSPleuraBLineAnnotation({
        annotationType: UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE,
      });
    },
    /**
     * Deletes the last annotation of the specified type
     * @param options - Object containing the annotationType to delete
     */
    deleteLastUSPleuraBLineAnnotation: ({ annotationType }) => {
      const activeViewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(activeViewportId);
      if (!toolGroup) {
        return;
      }
      const usAnnotation = toolGroup.getToolInstance(UltrasoundPleuraBLineTool.toolName);
      const viewport = cornerstoneViewportService.getCornerstoneViewport(activeViewportId);
      if (!usAnnotation || !isImageListViewport(viewport)) {
        return false;
      }
      const imageId = viewport.getCurrentImageId();
      if (!imageId) {
        return false;
      }

      // The tool's group can span many frames. Keep deletion on the displayed
      // image and let Cornerstone apply the pane's collection and editing policy.
      const latest = UltrasoundPleuraBLineTool.filterAnnotations(
        viewport.element,
        id => id === imageId
      )
        .filter(line => line.data.annotationType === annotationType)
        .at(-1);
      if (!latest?.annotationUID) {
        return false;
      }
      const removed = annotation.state.removeAnnotation(latest.annotationUID, {
        viewport,
        recordHistory: true,
      });
      if (removed) {
        viewport.render();
      }
      return removed;
    },

    /**
     * Convenience method to delete the last pleura line annotation
     */
    deleteLastPleuraAnnotation: () => {
      actions.deleteLastUSPleuraBLineAnnotation({
        annotationType: UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.PLEURA,
      });
    },
    /**
     * Convenience method to delete the last B-line annotation
     */
    deleteLastBLineAnnotation: () => {
      actions.deleteLastUSPleuraBLineAnnotation({
        annotationType: UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE,
      });
    },
    /**
     * Toggles a boolean attribute of the ultrasound annotation tool
     * @param options - Object containing the attribute name to toggle
     */
    toggleUSToolAttribute: ({ attribute }) => {
      const activeViewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(activeViewportId);
      if (!toolGroup) {
        return;
      }
      const configuration = toolGroup.getToolConfiguration(UltrasoundPleuraBLineTool.toolName);
      if (!configuration) {
        return;
      }
      actions.setUSToolAttribute({ attribute, value: !configuration[attribute] });
    },
    setUSToolAttribute: ({ attribute, value }) => {
      const activeViewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(activeViewportId);
      if (
        toolGroup?.setToolConfiguration(UltrasoundPleuraBLineTool.toolName, {
          [attribute]: value,
        })
      ) {
        if (attribute === 'showFanAnnotations') {
          setShowPercentage(value);
        }
        notifyUltrasoundSettingsChanged();
      }
    },
    /**
     * Toggles the display of fan annotations
     */
    toggleDisplayFanAnnotation: () => {
      actions.toggleUSToolAttribute({
        attribute: 'showFanAnnotations',
      });
    },
    /**
     * Toggles the display of the depth guide
     */
    toggleDepthGuide: () => {
      actions.toggleUSToolAttribute({
        attribute: 'drawDepthGuide',
      });
    },
    /**
     * Sets the depth guide display state
     * @param options - Object containing the boolean value to set
     */
    setDepthGuide: ({ value }) => {
      actions.setUSToolAttribute({
        attribute: 'drawDepthGuide',
        value,
      });
    },
    /**
     * Sets the fan annotation display state
     * @param options - Object containing the boolean value to set
     */
    setDisplayFanAnnotation: ({ value }) => {
      actions.setUSToolAttribute({
        attribute: 'showFanAnnotations',
        value,
      });
    },
    /**
     * Sets whether to show the pleura percentage in the viewport overlay; the
     * overlays follow the setting.
     * @param options - Object containing the boolean value to set
     */
    setShowPleuraPercentage: ({ value }) => {
      setShowPercentage(value);
    },
    /**
     * Generates a JSON representation of the ultrasound annotations
     * @param labels - Array of annotation labels
     * @param imageIds - Array of image IDs to include in the JSON
     * @returns A JSON object containing the annotations data or undefined if generation fails
     */
    generateUSPleuraBLineAnnotationsJSON: (labels: string[] = [], imageIds: string[] = []) => {
      const activeViewportId = viewportGridService.getActiveViewportId();
      const viewport = cornerstoneViewportService.getCornerstoneViewport(activeViewportId);
      // The viewport shows no image before its first draw.
      const imageId = isImageListViewport(viewport) && viewport.getCurrentImageId();
      if (!imageId) {
        return;
      }

      const toolGroup = toolGroupService.getToolGroupForViewport(activeViewportId);
      if (!toolGroup) {
        return;
      }
      const usAnnotation = toolGroup.getToolInstance(UltrasoundPleuraBLineTool.toolName);
      if (usAnnotation) {
        const configuration = toolGroup.getToolConfiguration(
          UltrasoundPleuraBLineTool.toolName
        ) as FanConfiguration;
        const frames = new Map(viewport.getImageIds().map((id, index) => [id, index]));
        const observed = imageIds.length ? new Set(imageIds) : null;
        const annotations = UltrasoundPleuraBLineTool.filterAnnotations(
          viewport.element,
          id => frames.has(id) && (!observed || observed.has(id))
        );
        const frame_annotations = {};
        annotations.forEach(annotation => {
          // Each annotation is on its own image: its pixels come from that image.
          const imageId = annotation.metadata.referencedImageId;
          const { annotationType } = annotation.data;
          const [point1, point2] = annotation.data.handles.points;
          const p1 = getPixelIndex(imageId, point1);
          const p2 = getPixelIndex(imageId, point2);
          const imageIdIndex = frames.get(imageId);
          if (frame_annotations[imageIdIndex] === undefined) {
            frame_annotations[imageIdIndex] = {
              pleura_lines: [],
              b_lines: [],
            };
          }
          if (annotationType === UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.PLEURA) {
            frame_annotations[imageIdIndex].pleura_lines.push([
              [p1[0], p1[1], 0],
              [p2[0], p2[1], 0],
            ]);
          } else if (
            annotationType === UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE
          ) {
            frame_annotations[imageIdIndex].b_lines.push([
              [p1[0], p1[1], 0],
              [p2[0], p2[1], 0],
            ]);
          }
        });

        // The instance of the image the viewport shows, from its metadata.
        const instance = metaData.get('instance', imageId);
        const json = {
          SOPInstanceUID: instance?.SOPInstanceUID,
          GrayscaleConversion: false,
          mask_type: 'fan',
          angle1: configuration.startAngle,
          angle2: configuration.endAngle,
          center_rows_px: configuration.center[0],
          center_cols_px: configuration.center[1],
          radius1: configuration.innerRadius,
          radius2: configuration.outerRadius,
          image_size_rows: instance?.Rows,
          image_size_cols: instance?.Columns,
          AnnotationLabels: labels,
          frame_annotations,
        };
        return json;
      }
    },
    /**
     * Downloads the ultrasound annotations as a JSON file
     * @param options - Object containing labels and imageIds arrays
     */
    downloadUSPleuraBLineAnnotationsJSON({ labels = [], imageIds = [] }) {
      const json = actions.generateUSPleuraBLineAnnotationsJSON(labels, imageIds);
      if (!json) {
        return;
      }

      // Convert JSON object to a string
      const jsonString = JSON.stringify(json, null, 2);

      // Create a blob with the JSON data
      const blob = new Blob([jsonString], { type: 'application/json' });
      downloadBlob(blob, {
        filename: `ultrasound_annotations_${new Date().toISOString().slice(0, 10)}.json`,
      });
    },
  };

  const definitions = {
    switchUSAnnotation: {
      commandFn: actions.switchUSPleuraBLineAnnotation,
    },
    deleteLastAnnotation: {
      commandFn: actions.deleteLastUSPleuraBLineAnnotation,
    },
    toggleDepthGuide: {
      commandFn: actions.toggleDepthGuide,
    },
    setDepthGuide: {
      commandFn: actions.setDepthGuide,
    },
    setShowPleuraPercentage: {
      commandFn: actions.setShowPleuraPercentage,
    },
    toggleUSToolAttribute: {
      commandFn: actions.toggleUSToolAttribute,
    },
    setUSToolAttribute: {
      commandFn: actions.setUSToolAttribute,
    },
    toggleDisplayFanAnnotation: {
      commandFn: actions.toggleDisplayFanAnnotation,
    },
    setDisplayFanAnnotation: {
      commandFn: actions.setDisplayFanAnnotation,
    },
    generateJSON: {
      commandFn: ({ labels = [], imageIds = [] }) =>
        actions.generateUSPleuraBLineAnnotationsJSON(labels, imageIds),
    },
    downloadJSON: {
      commandFn: actions.downloadUSPleuraBLineAnnotationsJSON,
    },
    switchUSAnnotationToPleuraLine: {
      commandFn: actions.switchUSPleuraBLineAnnotationToPleuraLine,
    },
    switchUSAnnotationToBLine: {
      commandFn: actions.switchUSPleuraBLineAnnotationToBLine,
    },
    deleteLastPleuraAnnotation: {
      commandFn: actions.deleteLastPleuraAnnotation,
    },
    deleteLastBLineAnnotation: {
      commandFn: actions.deleteLastBLineAnnotation,
    },
  };

  return {
    actions,
    definitions,
    defaultContext: 'CORNERSTONE',
  };
}

export default commandsModule;
