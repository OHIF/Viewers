import areaOfPolygon from './areaOfPolygon';

import { PubSubService } from '@ohif/core';
import i18n from '@ohif/i18n';

const EVENTS = {
  LABEL_UPDATED: 'labelUpdated',
  GRAPHIC_UPDATED: 'graphicUpdated',
  REMOVED: 'removed',
};

/**
 * Represents a single annotation for the Microscopy Viewer
 */
class RoiAnnotation extends PubSubService {
  constructor(roiGraphic, owner, label = '') {
    super(EVENTS);
    this.uid = roiGraphic.uid;
    this.roiGraphic = roiGraphic;
    this.displaySetId = owner.displaySetId;
    this.readOnly = owner.readOnly;
    this.studyInstanceUID = owner.studyInstanceUID;
    this.seriesInstanceUID = owner.seriesInstanceUID;
    this.label = label;
    this.setMeasurements();
  }

  /**
   * When called will trigger the REMOVED event
   */
  destroy() {
    this._broadcastEvent(EVENTS.REMOVED, this);
  }

  /**
   * Updates the ROI graphic for the annotation and triggers the GRAPHIC_UPDATED
   * event
   *
   * @param {Object} roiGraphic
   */
  setRoiGraphic(roiGraphic) {
    this.roiGraphic = roiGraphic;
    this.setMeasurements();
    this._broadcastEvent(EVENTS.GRAPHIC_UPDATED, this);
  }

  /**
   * Update ROI measurement values based on its scoord3d coordinates.
   *
   * @returns {void}
   */
  setMeasurements() {
    const type = this.roiGraphic.scoord3d.graphicType;
    const coordinates = this.roiGraphic.scoord3d.graphicData;

    switch (type) {
      case 'ELLIPSE':
        // The two diameters may differ for an ellipse imported from SR.
        const diameter = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        const major = diameter(coordinates[0], coordinates[1]);
        const minor = coordinates.length === 4 ? diameter(coordinates[2], coordinates[3]) : major;
        this._area = (Math.PI * major * minor) / 4;
        this._length = undefined;
        break;

      case 'POLYGON':
        const areaPolygon = areaOfPolygon(coordinates);
        this._area = areaPolygon;
        this._length = undefined;
        break;

      case 'POINT':
        this._area = undefined;
        this._length = undefined;
        break;

      case 'POLYLINE':
        let len = 0;
        for (let i = 1; i < coordinates.length; i++) {
          const p1 = coordinates[i - 1];
          const p2 = coordinates[i];

          let xLen = p2[0] - p1[0];
          let yLen = p2[1] - p1[1];

          xLen *= xLen;
          yLen *= yLen;
          len += Math.sqrt(xLen + yLen);
        }

        this._area = undefined;
        this._length = len;
        break;
    }
  }

  /**
   * Update the label for the annotation and triggers the LABEL_UPDATED event
   *
   * @param {String} label New label for the annotation
   */
  setLabel(label, finding) {
    this.label = label || (finding && finding.CodeMeaning);
    this.finding = finding || {
      CodingSchemeDesignator: '@ohif/extension-dicom-microscopy',
      CodeValue: label,
      CodeMeaning: label,
    };
    this._broadcastEvent(EVENTS.LABEL_UPDATED, this);
  }

  /**
   * Returns the geometry type of the annotation concatenated with the label
   * defined for the annotation.
   * Difference with getDetailedLabel() is that this will return empty string for empty
   * label.
   *
   * @returns {String} Text with geometry type and label
   */
  getLabel() {
    const label = this.label ? `${this.label}` : '';
    return label;
  }

  /**
   * Returns the geometry type of the annotation concatenated with the label
   * defined for the annotation
   *
   * @returns {String} Text with geometry type and label
   */
  getDetailedLabel() {
    const translatedEmpty = i18n?.t('MeasurementTable:empty') || '(empty)';
    const label = this.label ? `${this.label}` : translatedEmpty;
    return label;
  }

  getLength() {
    return this._length;
  }

  getArea() {
    return this._area;
  }
}

export { EVENTS };

export default RoiAnnotation;
