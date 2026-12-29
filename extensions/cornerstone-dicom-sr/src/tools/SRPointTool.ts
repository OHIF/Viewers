import type { Types } from '@cornerstonejs/core';
import { ProbeTool, drawing, annotation as csAnnotation } from '@cornerstonejs/tools';

import type { Types as ToolTypes } from '@cornerstonejs/tools';

type SVGDrawingHelper = ToolTypes.SVGDrawingHelper;
type StyleSpecifier = ToolTypes.AnnotationStyle.StyleSpecifier;
type ProbeAnnotation = ToolTypes.ToolSpecificAnnotationTypes.ProbeAnnotation;

import { getSRPointTextLines } from '../utils/srToolGetTextLines';

const { drawPath, drawTextBox } = drawing;

const CROSS_SIZE = 6;

/**
 * SRPoint: sub-type of Probe for DICOM SR SCOORD/SCOORD3D points.
 * Renders a cross (plus) marker per medical imaging convention;
 * shows label only, no intensity/coordinates.
 */
class SRPointTool extends ProbeTool {
  static toolName = 'SRPoint';

  constructor(toolProps, defaultToolProps) {
    super(toolProps, {
      ...defaultToolProps,
      configuration: {
        ...defaultToolProps?.configuration,
        getTextLines: getSRPointTextLines,
        handleRadius: 6,
        textCanvasOffset: { x: 4, y: 4 },
      },
    });
  }

  renderAnnotation = (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ): boolean => {
    let renderStatus = false;
    const { viewport } = enabledElement;
    const { element } = viewport;
    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID?.();

    const annotations = csAnnotation.state.getAnnotations(
      FrameOfReferenceUID
        ? { toolName: this.getToolName(), FrameOfReferenceUID }
        : { toolName: this.getToolName() }
    ) as ProbeAnnotation[];
    if (!annotations?.length) {
      return renderStatus;
    }

    // The scope, the collections and the eyes of the viewport decide what it draws.
    const filteredAnnotations = this.filterInteractableAnnotationsForElement(
      element,
      annotations
    ) as ProbeAnnotation[];
    if (!filteredAnnotations?.length) {
      return renderStatus;
    }

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewportId: enabledElement.viewport.id,
      viewport: enabledElement.viewport,
    } as StyleSpecifier;

    for (const annotation of filteredAnnotations) {
      const annotationUID = annotation.annotationUID;
      const data = annotation.data;
      const point = data.handles.points[0];
      const [canvasX, canvasY] = viewport.worldToCanvas(point);

      styleSpecifier.annotationUID = annotationUID;
      const { color, lineWidth, lineDash } = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });

      const size = Number(this.configuration?.handleRadius) || CROSS_SIZE;
      const cx = Number(canvasX);
      const cy = Number(canvasY);
      const crossPaths: [number, number][][] = [
        [
          [cx, cy - size],
          [cx, cy + size],
        ],
        [
          [cx - size, cy],
          [cx + size, cy],
        ],
      ];
      drawPath(svgDrawingHelper, annotationUID, 'cross', crossPaths, {
        color: color as string,
        lineWidth: Number(lineWidth) || 2,
        lineDash: lineDash as string,
      });

      renderStatus = true;

      const options = this.getLinkedTextBoxStyle(styleSpecifier, annotation);
      if (options?.visibility !== false) {
        const targetId = this.getTargetId(viewport, data);
        const textLines = this.configuration.getTextLines(data, targetId);
        if (textLines?.length) {
          const textCanvasCoordinates = [
            cx + (this.configuration?.textCanvasOffset?.x ?? 4),
            cy + (this.configuration?.textCanvasOffset?.y ?? 4),
          ];
          drawTextBox(
            svgDrawingHelper,
            annotationUID,
            '0',
            textLines,
            [textCanvasCoordinates[0], textCanvasCoordinates[1]],
            { ...options, padding: options.padding ?? 4 }
          );
        }
      }
    }

    return renderStatus;
  };
}

export default SRPointTool;
