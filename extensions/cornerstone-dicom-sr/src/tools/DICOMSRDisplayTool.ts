import { findingLabels } from '../findingLabels';
import { Types, metaData, utilities as csUtils } from '@cornerstonejs/core';
import {
  AnnotationTool,
  annotation as csAnnotation,
  drawing,
  utilities,
  Types as cs3DToolsTypes,
} from '@cornerstonejs/tools';
import { SCOORDTypes } from '../enums';
import toolNames from './toolNames';

/**
 * Draws a finding of a structured report as the report stores it, with the
 * values the report gives: the findings that no SR adapter reads as a tool
 * annotation. The annotations are read-only; the collection, the scope and
 * the eyes of each viewport decide which of them it draws.
 */
export default class DICOMSRDisplayTool extends AnnotationTool {
  static toolName = toolNames.DICOMSRDisplay;

  constructor(
    toolProps = {},
    defaultToolProps = {
      configuration: {},
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  _getTextBoxLinesFromLabels(labels) {
    // At most 5 lines: a label and the main values.
    const labelLength = Math.min(labels?.length ?? 0, 5);
    const lines = [];

    for (let i = 0; i < labelLength; i++) {
      const labelEntry = labels[i];
      // A comment is a label without a value.
      lines.push(
        labelEntry.value === ''
          ? labelEntry.label
          : `${_labelToShorthand(labelEntry.label)}${labelEntry.value}`
      );
    }

    return lines;
  }

  // A display of a report has no handles to grab, and draws nothing new.
  isPointNearTool = () => null;
  getHandleNearImagePoint = () => null;
  addNewAnnotation = () => null;
  handleSelectedCallback = () => undefined;
  toolSelectedCallback = () => undefined;

  renderAnnotation = (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: cs3DToolsTypes.SVGDrawingHelper
  ): boolean => {
    const { viewport } = enabledElement;
    const { element } = viewport;
    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID?.();

    const stored = csAnnotation.state.getAnnotations(
      FrameOfReferenceUID
        ? { toolName: this.getToolName(), FrameOfReferenceUID }
        : { toolName: this.getToolName() }
    );
    if (!stored?.length) {
      return false;
    }

    const annotations = this.filterInteractableAnnotationsForElement(element, stored);
    if (!annotations?.length) {
      return false;
    }

    const styleSpecifier: cs3DToolsTypes.AnnotationStyle.StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewportId: viewport.id,
      viewport,
    } as cs3DToolsTypes.AnnotationStyle.StyleSpecifier;

    let rendered = false;
    for (const annotation of annotations) {
      const { annotationUID } = annotation;
      const { renderableData } = annotation.data as { renderableData?: Record<string, unknown[]> };
      const { referencedImageId } = annotation.metadata;
      if (!renderableData) {
        continue;
      }

      styleSpecifier.annotationUID = annotationUID;
      const options = {
        color: this.getStyle('color', styleSpecifier, annotation),
        lineDash: this.getStyle('lineDash', styleSpecifier, annotation),
        lineWidth: this.getStyle('lineWidth', styleSpecifier, annotation),
      };

      for (const GraphicType of Object.keys(renderableData)) {
        const renderableDataForGraphicType = renderableData[GraphicType];

        let renderMethod;
        let canvasCoordinatesAdapter;

        switch (GraphicType) {
          case SCOORDTypes.POINT:
            renderMethod = this.renderPoint;
            break;
          case SCOORDTypes.MULTIPOINT:
            renderMethod = this.renderMultipoint;
            break;
          case SCOORDTypes.POLYLINE:
            renderMethod = this.renderPolyLine;
            break;
          case SCOORDTypes.CIRCLE:
            renderMethod = this.renderEllipse;
            break;
          case SCOORDTypes.ELLIPSE:
            renderMethod = this.renderEllipse;
            canvasCoordinatesAdapter = utilities.math.ellipse.getCanvasEllipseCorners;
            break;
          default:
            // The finding keeps its values; only its drawing is missing.
            continue;
        }

        const canvasCoordinates = renderMethod.call(
          this,
          svgDrawingHelper,
          viewport,
          renderableDataForGraphicType,
          annotationUID,
          referencedImageId,
          options
        );

        this.renderTextBox(
          svgDrawingHelper,
          viewport,
          canvasCoordinates,
          canvasCoordinatesAdapter,
          annotation,
          styleSpecifier,
          options
        );
        rendered = true;
      }
    }
    return rendered;
  };

  renderPolyLine(
    svgDrawingHelper,
    viewport,
    renderableData,
    annotationUID,
    referencedImageId,
    options
  ) {
    const drawingOptions = {
      color: options.color,
      width: options.lineWidth,
      lineDash: options.lineDash,
    };
    let allCanvasCoordinates = [];
    renderableData.forEach((data, index) => {
      const canvasCoordinates = data.map(p => viewport.worldToCanvas(p));
      const lineUID = `${index}`;

      if (canvasCoordinates.length === 2) {
        drawing.drawLine(
          svgDrawingHelper,
          annotationUID,
          lineUID,
          canvasCoordinates[0],
          canvasCoordinates[1],
          drawingOptions
        );
      } else {
        drawing.drawPolyline(
          svgDrawingHelper,
          annotationUID,
          lineUID,
          canvasCoordinates,
          drawingOptions
        );
      }

      allCanvasCoordinates = allCanvasCoordinates.concat(canvasCoordinates);
    });

    return allCanvasCoordinates;
  }

  renderMultipoint(
    svgDrawingHelper,
    viewport,
    renderableData,
    annotationUID,
    referencedImageId,
    options
  ) {
    let canvasCoordinates;
    renderableData.forEach((data, index) => {
      canvasCoordinates = data.map(p => viewport.worldToCanvas(p));
      drawing.drawHandles(svgDrawingHelper, annotationUID, `${index}`, canvasCoordinates, {
        color: options.color,
      });
    });
    return canvasCoordinates;
  }

  renderPoint(
    svgDrawingHelper,
    viewport,
    renderableData,
    annotationUID,
    referencedImageId,
    options
  ) {
    const canvasCoordinates = [];
    renderableData.forEach((data, index) => {
      const point = data[0];
      const tip = viewport.worldToCanvas(point);
      canvasCoordinates.push(tip);

      let tail;
      if (data[1] !== undefined) {
        tail = viewport.worldToCanvas(data[1]);
      } else if (referencedImageId) {
        // The other end of the arrow, a tenth of the image away.
        const imagePixelModule = metaData.get('imagePixelModule', referencedImageId);
        const xOffset = imagePixelModule ? imagePixelModule.columns / 10 : 10;
        const yOffset = imagePixelModule ? imagePixelModule.rows / 10 : 10;
        const imagePoint = csUtils.worldToImageCoords(referencedImageId, point);
        const arrowEnd = csUtils.imageToWorldCoords(referencedImageId, [
          imagePoint[0] + xOffset,
          imagePoint[1] + yOffset,
        ]);
        tail = viewport.worldToCanvas(arrowEnd);
      } else {
        // A 3D point names no image: the arrow is a fixed size on the canvas.
        tail = [tip[0] + 30, tip[1] + 30];
      }
      canvasCoordinates.push(tail);

      drawing.drawArrow(svgDrawingHelper, annotationUID, `${index}`, tail, tip, {
        color: options.color,
        width: options.lineWidth,
      });
    });

    return canvasCoordinates;
  }

  renderEllipse(
    svgDrawingHelper,
    viewport,
    renderableData,
    annotationUID,
    referencedImageId,
    options
  ) {
    let canvasCoordinates;
    renderableData.forEach((data, index) => {
      if (data.length === 0) {
        // An oblique ellipse has no drawing yet.
        return;
      }

      const drawingOptions = {
        color: options.color,
        width: options.lineWidth,
        lineDash: options.lineDash,
      };
      canvasCoordinates = data.map(p => viewport.worldToCanvas(p));

      if (canvasCoordinates.length === 2) {
        // A 3D circle that names no image: its center and a point on it.
        const [center, onCircle] = canvasCoordinates;
        const radius = Math.hypot(onCircle[0] - center[0], onCircle[1] - center[1]);
        drawing.drawCircle(
          svgDrawingHelper,
          annotationUID,
          `${index}`,
          center,
          radius,
          drawingOptions
        );
        return;
      }

      // The ends of both axes, on the canvas, carry the rotation and the flips of any viewport.
      drawing.drawEllipseByCoordinates(
        svgDrawingHelper,
        annotationUID,
        `${index}`,
        canvasCoordinates,
        drawingOptions
      );
    });

    return canvasCoordinates;
  }

  renderTextBox(
    svgDrawingHelper,
    viewport,
    canvasCoordinates,
    canvasCoordinatesAdapter,
    annotation,
    styleSpecifier,
    options: { color?: unknown } = {}
  ) {
    if (!canvasCoordinates?.length || !annotation) {
      return;
    }

    const { annotationUID, data = {} } = annotation;
    const textLines = this._getTextBoxLinesFromLabels(findingLabels(data));
    if (!textLines.length) {
      return;
    }

    const adaptedCanvasCoordinates =
      typeof canvasCoordinatesAdapter === 'function'
        ? canvasCoordinatesAdapter(canvasCoordinates)
        : canvasCoordinates;
    const textBox = data.handles?.textBox ?? {};
    // The position is presentation of this viewport, never written to the
    // read-only annotation.
    const textBoxPosition = textBox.worldPosition
      ? viewport.worldToCanvas(textBox.worldPosition)
      : utilities.drawing.getTextBoxCoordsCanvas(adaptedCanvasCoordinates);

    drawing.drawLinkedTextBox(
      svgDrawingHelper,
      annotationUID,
      '1',
      textLines,
      textBoxPosition,
      canvasCoordinates,
      {},
      {
        ...this.getLinkedTextBoxStyle(styleSpecifier, annotation),
        color: options.color,
      }
    );
  }
}

const SHORT_HAND_MAP = {
  'Short Axis': 'W: ',
  'Long Axis': 'L: ',
  AREA: 'Area: ',
  Length: '',
  CORNERSTONEFREETEXT: '',
};

function _labelToShorthand(label) {
  const shortHand = SHORT_HAND_MAP[label];
  if (shortHand !== undefined) {
    return shortHand;
  }
  return `${label}: `;
}
