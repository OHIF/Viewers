import ViewerManager, { EVENTS as ViewerEvents } from '../tools/viewerManager';
import RoiAnnotation, { EVENTS as AnnotationEvents } from '../utils/RoiAnnotation';
import styles from '../utils/styles';
import { PubSubService } from '@ohif/core';

const EVENTS = {
  ANNOTATION_UPDATED: 'annotationUpdated',
  ANNOTATION_SELECTED: 'annotationSelected',
  ANNOTATION_REMOVED: 'annotationRemoved',
  RELABEL: 'relabel',
  DELETE: 'delete',
};

/**
 * MicroscopyService is responsible to manage multiple third-party API's
 * microscopy viewers expose methods to manage the interaction with these
 * viewers and handle their ROI graphics to create, remove and modify the
 * ROI annotations relevant to the application
 */
export default class MicroscopyService extends PubSubService {
  public static REGISTRATION = servicesManager => {
    return {
      name: 'microscopyService',
      altName: 'MicroscopyService',
      create: props => {
        return new MicroscopyService(props);
      },
    };
  };

  servicesManager: any;

  private readonly peerImport: (id: string) => Promise<typeof import('dicom-microscopy-viewer')>;
  readonly managedViewers = new Set<ViewerManager>();
  roiUids = new Set();
  annotations = {};
  selectedAnnotation = null;
  pendingFocus = false;
  /** Whether the ROIs of the managed viewers show. */
  isROIsVisible = true;
  /** The interactions that `activateInteractions` set last, as [name, options] pairs. */
  activeInteractions?: [string, Record<string, any>][];

  constructor({ servicesManager, extensionManager }) {
    super(EVENTS);
    this.servicesManager = servicesManager;
    this.peerImport = extensionManager.appConfig.peerImport;
    this._onRoiAdded = this._onRoiAdded.bind(this);
    this._onRoiModified = this._onRoiModified.bind(this);
    this._onRoiRemoved = this._onRoiRemoved.bind(this);
    this._onRoiUpdated = this._onRoiUpdated.bind(this);
    this._onRoiSelected = this._onRoiSelected.bind(this);
  }

  /**
   * Clears all the annotations and managed viewers, setting the manager state
   * to its initial state
   */
  clear() {
    this.managedViewers.forEach(viewer => this.removeViewer(viewer));
    for (const key in this.annotations) {
      this.annotations[key].destroy();
      delete this.annotations[key];
    }

    this.roiUids.clear();
    this.selectedAnnotation = null;
    this.pendingFocus = false;
    this.isROIsVisible = true;
    this.activeInteractions = undefined;
  }

  /**
   * The annotations, the slide viewers and the interactions of a mode end
   * with it: the next mode starts with none.
   */
  public onModeExit(): void {
    this.clear();
  }

  public importDicomMicroscopyViewer() {
    return this.peerImport('dicom-microscopy-viewer');
  }

  /**
   * Observes when a ROI graphic is added, creating the correspondent annotation
   * from the current graphic.
   * Creates a subscription for label updating for the created annotation and
   * publishes an ANNOTATION_UPDATED event when it happens.
   * Also triggers the relabel process after the graphic is placed.
   *
   * @param {Object} data The published data
   * @param {Object} data.roiGraphic The added ROI graphic object
   * @param {ViewerManager} data.managedViewer The origin viewer for the event
   */
  _onRoiAdded(data) {
    const { roiGraphic, managedViewer, label } = data;
    const roiAnnotation = new RoiAnnotation(roiGraphic, managedViewer);

    this.roiUids.add(roiGraphic.uid);
    this.annotations[roiGraphic.uid] = roiAnnotation;

    roiAnnotation.subscribe(AnnotationEvents.LABEL_UPDATED, () => {
      this._broadcastEvent(EVENTS.ANNOTATION_UPDATED, roiAnnotation);
    });

    if (label !== undefined) {
      roiAnnotation.setLabel(label);
    } else {
      const onRelabel = item =>
        managedViewer.updateROIProperties({
          uid: roiGraphic.uid,
          properties: { label: item.label, finding: item.finding },
        });
      this.triggerRelabel(roiAnnotation, true, onRelabel);
    }
  }

  /**
   * Observes when a ROI graphic is modified, updating the correspondent
   * annotation from the current graphic.
   *
   * @param {Object} data The published data
   * @param {Object} data.roiGraphic The modified ROI graphic object
   */
  _onRoiModified(data) {
    const { roiGraphic, managedViewer } = data;
    const roiAnnotation = this.getAnnotation(roiGraphic.uid);
    if (
      !roiAnnotation ||
      roiAnnotation.readOnly ||
      roiAnnotation.displaySetId !== managedViewer.displaySetId
    ) {
      return;
    }
    roiAnnotation.setRoiGraphic(roiGraphic);
  }

  /**
   * Observes when a ROI graphic is removed, reflecting the removal in the
   * annotations' state.
   *
   * @param {Object} data The published data
   * @param {Object} data.roiGraphic The removed ROI graphic object
   */
  _onRoiRemoved(data) {
    const { roiGraphic, managedViewer } = data;
    const annotation = this.annotations[roiGraphic.uid];
    if (
      !annotation ||
      annotation.readOnly ||
      annotation.displaySetId !== managedViewer.displaySetId
    ) {
      return;
    }
    this.roiUids.delete(roiGraphic.uid);
    annotation.destroy();
    delete this.annotations[roiGraphic.uid];
    this._broadcastEvent(EVENTS.ANNOTATION_REMOVED, roiGraphic);
  }

  /**
   * Observes any changes on ROI graphics and synchronize all the managed
   * viewers to reflect those changes.
   * Also publishes an ANNOTATION_UPDATED event to notify the subscribers.
   *
   * @param {Object} data The published data
   * @param {Object} data.roiGraphic The added ROI graphic object
   * @param {ViewerManager} data.managedViewer The origin viewer for the event
   */
  _onRoiUpdated(data) {
    const { roiGraphic, managedViewer } = data;
    this.synchronizeViewers(managedViewer);
    this._broadcastEvent(EVENTS.ANNOTATION_UPDATED, this.getAnnotation(roiGraphic.uid));
  }

  /**
   * Observes when an ROI is selected.
   * Also publishes an ANNOTATION_SELECTED event to notify the subscribers.
   *
   * @param {Object} data The published data
   * @param {Object} data.roiGraphic The added ROI graphic object
   * @param {ViewerManager} data.managedViewer The origin viewer for the event
   */
  _onRoiSelected(data) {
    const { roiGraphic, managedViewer } = data;
    const selectedAnnotation = this.getAnnotation(roiGraphic?.uid);
    if (
      selectedAnnotation &&
      selectedAnnotation.displaySetId === managedViewer.displaySetId &&
      selectedAnnotation !== this.getSelectedAnnotation()
    ) {
      if (this.selectedAnnotation) {
        this.clearSelection();
      }
      this.selectedAnnotation = selectedAnnotation;
      this._broadcastEvent(EVENTS.ANNOTATION_SELECTED, selectedAnnotation);
    }
  }

  /**
   * Creates the subscriptions for the managed viewer being added
   *
   * @param {ViewerManager} managedViewer The viewer being added
   */
  _addManagedViewerSubscriptions(managedViewer) {
    managedViewer._roiAddedSubscription = managedViewer.subscribe(
      ViewerEvents.ADDED,
      this._onRoiAdded
    );
    managedViewer._roiModifiedSubscription = managedViewer.subscribe(
      ViewerEvents.MODIFIED,
      this._onRoiModified
    );
    managedViewer._roiRemovedSubscription = managedViewer.subscribe(
      ViewerEvents.REMOVED,
      this._onRoiRemoved
    );
    managedViewer._roiUpdatedSubscription = managedViewer.subscribe(
      ViewerEvents.UPDATED,
      this._onRoiUpdated
    );
    managedViewer._roiSelectedSubscription = managedViewer.subscribe(
      ViewerEvents.SELECTED,
      this._onRoiSelected
    );
  }

  /**
   * Removes the subscriptions for the managed viewer being removed
   *
   * @param {ViewerManager} managedViewer The viewer being removed
   */
  _removeManagedViewerSubscriptions(managedViewer) {
    managedViewer._roiAddedSubscription && managedViewer._roiAddedSubscription.unsubscribe();
    managedViewer._roiModifiedSubscription && managedViewer._roiModifiedSubscription.unsubscribe();
    managedViewer._roiRemovedSubscription && managedViewer._roiRemovedSubscription.unsubscribe();
    managedViewer._roiUpdatedSubscription && managedViewer._roiUpdatedSubscription.unsubscribe();
    managedViewer._roiSelectedSubscription && managedViewer._roiSelectedSubscription.unsubscribe();

    managedViewer._roiAddedSubscription = null;
    managedViewer._roiModifiedSubscription = null;
    managedViewer._roiRemovedSubscription = null;
    managedViewer._roiUpdatedSubscription = null;
    managedViewer._roiSelectedSubscription = null;
  }

  private viewersForDisplaySet(displaySetId: string) {
    return Array.from(this.managedViewers).filter(viewer => viewer.displaySetId === displaySetId);
  }

  /**
   * Restores the created annotations for the viewer being added
   *
   * @param {ViewerManager} managedViewer The viewer being added
   */
  _restoreAnnotations(managedViewer) {
    const annotations = this.getAnnotationsForDisplaySet(managedViewer.displaySetId);
    annotations.forEach(roiAnnotation => {
      managedViewer.addRoiGraphic(roiAnnotation.roiGraphic);
    });
  }

  /**
   * Creates a managed viewer instance for the given third-party API's viewer.
   * Restores existing annotations for the given study/series.
   * Adds event subscriptions for the viewer being added.
   * Focuses the selected annotation when the viewer is being loaded into the
   * active viewport.
   *
   * @param viewer - Third-party viewer API's object to be managed
   * @param viewportId - The viewport Id where the viewer will be loaded
   * @param container - The DOM element where it will be rendered
   * @param studyInstanceUID - The study UID of the loaded image
   * @param seriesInstanceUID - The series UID of the loaded image
   * @param displaySets - All displaySets related to the same StudyInstanceUID
   *
   * @returns {ViewerManager} managed viewer
   */
  addViewer(viewer, viewportId: string, container: HTMLElement, displaySet: AppTypes.DisplaySet) {
    // Check if a viewer already exists for this viewportId
    const existingViewer = Array.from(this.managedViewers).find(mv => mv.viewportId === viewportId);
    if (existingViewer) {
      // If a viewer exists, remove it first
      this.removeViewer(existingViewer);
    }

    const managedViewer = new ViewerManager(viewer, viewportId, container, displaySet);

    this._restoreAnnotations(managedViewer);
    this.managedViewers.add(managedViewer);
    this._addManagedViewerSubscriptions(managedViewer);
    if (!this.isROIsVisible) {
      managedViewer.hideROIs();
    }
    if (this.activeInteractions) {
      managedViewer.activateInteractions(this.activeInteractions);
    }

    if (this.pendingFocus && this.selectedAnnotation?.displaySetId === managedViewer.displaySetId) {
      this.pendingFocus = false;
      this.focusAnnotation(this.selectedAnnotation, viewportId);
    }

    return managedViewer;
  }

  /** A delayed cleanup must never release a newer viewer in the same pane. */
  removeViewer(managedViewer: ViewerManager) {
    if (this.managedViewers.delete(managedViewer)) {
      this._removeManagedViewerSubscriptions(managedViewer);
      managedViewer.destroy();
    }
  }

  /**
   * Toggle ROIs visibility
   */
  toggleROIsVisibility() {
    this.isROIsVisible ? this.hideROIs() : this.showROIs();
    this.isROIsVisible = !this.isROIsVisible;
  }

  /**
   * Hide all ROIs
   */
  hideROIs() {
    this.managedViewers.forEach(mv => mv.hideROIs());
  }

  /** Show all ROIs */
  showROIs() {
    this.managedViewers.forEach(mv => mv.showROIs());
  }

  /**
   * Returns a RoiAnnotation instance for the given ROI UID
   *
   * @param {String} uid UID of the annotation
   *
   * @returns {RoiAnnotation} The RoiAnnotation instance found for the given UID
   */
  getAnnotation(uid) {
    return this.annotations[uid];
  }

  /**
   * Returns all the RoiAnnotation instances being managed
   *
   * @returns {Array} All RoiAnnotation instances
   */
  getAnnotations() {
    const annotations: RoiAnnotation[] = [];
    Object.keys(this.annotations).forEach(uid => {
      annotations.push(this.getAnnotation(uid));
    });
    return annotations;
  }

  getAnnotationsForDisplaySet(displaySetId: string) {
    return this.getAnnotations().filter(annotation => annotation.displaySetId === displaySetId);
  }

  /**
   * Returns the selected RoiAnnotation instance or null if none is selected
   *
   * @returns {RoiAnnotation} The selected RoiAnnotation instance
   */
  getSelectedAnnotation() {
    return this.selectedAnnotation;
  }

  /**
   * Clear current RoiAnnotation selection
   */
  clearSelection() {
    if (this.selectedAnnotation) {
      this.setROIStyle(this.selectedAnnotation.uid, {
        stroke: {
          color: '#00ff00',
        },
      });
    }
    this.selectedAnnotation = null;
  }

  /**
   * Selects the given RoiAnnotation instance, publishing an ANNOTATION_SELECTED
   * event to notify all the subscribers
   *
   * @param {RoiAnnotation} roiAnnotation The instance to be selected
   */
  selectAnnotation(roiAnnotation) {
    if (this.selectedAnnotation) {
      this.clearSelection();
    }

    this.selectedAnnotation = roiAnnotation;
    this._broadcastEvent(EVENTS.ANNOTATION_SELECTED, roiAnnotation);
    this.setROIStyle(roiAnnotation.uid, styles.active);
  }

  /**
   * Toggles overview map
   *
   * @param viewportId The active viewport index
   * @returns {void}
   */
  toggleOverviewMap(viewportId) {
    const managedViewers = Array.from(this.managedViewers);
    const managedViewer = managedViewers.find(mv => mv.viewportId === viewportId);
    if (managedViewer) {
      managedViewer.toggleOverviewMap();
    }
  }

  /**
   * Removes a RoiAnnotation instance from the managed annotations and reflects
   * its removal on all third-party viewers being managed
   *
   * @param {RoiAnnotation} roiAnnotation The instance to be removed
   */
  removeAnnotation(roiAnnotation) {
    if (
      !roiAnnotation ||
      roiAnnotation.readOnly ||
      this.annotations[roiAnnotation.uid] !== roiAnnotation
    ) {
      return;
    }
    const { uid, displaySetId } = roiAnnotation;
    const managedViewers = this.viewersForDisplaySet(displaySetId);
    managedViewers.forEach(managedViewer => managedViewer.removeRoiGraphic(uid));

    if (this.annotations[uid]) {
      this.roiUids.delete(uid);
      this.annotations[uid].destroy();
      delete this.annotations[uid];

      this._broadcastEvent(EVENTS.ANNOTATION_REMOVED, roiAnnotation);
    }
  }

  /**
   * Focus the given RoiAnnotation instance by changing the slide view
   * state of the managed viewer with the given viewport index.
   * If the image for the given annotation is not yet loaded into the viewport,
   * it will set a pendingFocus flag to true in order to perform the focus when
   * the managed viewer instance is created.
   *
   * @param {RoiAnnotation} roiAnnotation RoiAnnotation instance to be focused
   * @param {string} viewportId Index of the viewport to focus
   */
  focusAnnotation(roiAnnotation, viewportId) {
    const filter = mv => mv.viewportId === viewportId;
    const managedViewer = Array.from(this.managedViewers).find(filter);
    if (managedViewer?.displaySetId === roiAnnotation.displaySetId) {
      managedViewer.setViewStateByExtent(roiAnnotation);
    } else {
      this.pendingFocus = true;
    }
  }

  /**
   * Synchronize the ROI graphics for all the managed viewers that has the same
   * series UID of the given managed viewer
   *
   * @param {ViewerManager} baseManagedViewer Reference managed viewer
   */
  synchronizeViewers(baseManagedViewer) {
    const managedViewers = this.viewersForDisplaySet(baseManagedViewer.displaySetId);
    if (managedViewers.length <= 1) {
      return;
    }
    const annotations = this.getAnnotationsForDisplaySet(baseManagedViewer.displaySetId);
    for (const managedViewer of managedViewers) {
      if (managedViewer !== baseManagedViewer) {
        // These calls suppress only the target's ROI events while restoring it.
        managedViewer.clearRoiGraphics();
        annotations.forEach(annotation => managedViewer.addRoiGraphic(annotation.roiGraphic));
      }
    }
  }

  /**
   * Activates interactions across all the viewers being managed
   *
   * @param {Array} interactions interactions
   */
  activateInteractions(interactions) {
    this.managedViewers.forEach(mv => mv.activateInteractions(interactions));
    this.activeInteractions = interactions;
  }

  getActiveInteractions() {
    return this.activeInteractions;
  }

  /**
   * Triggers the relabelling process for the given RoiAnnotation instance, by
   * publishing the RELABEL event to notify the subscribers
   *
   * @param {RoiAnnotation} roiAnnotation The instance to be relabelled
   * @param {boolean} newAnnotation Whether the annotation is newly drawn (so it deletes on cancel).
   */
  triggerRelabel(
    roiAnnotation,
    newAnnotation = false,
    onRelabel?: (properties: { label: string }) => void
  ) {
    if (!onRelabel) {
      onRelabel = ({ label }) =>
        this.viewersForDisplaySet(roiAnnotation.displaySetId).forEach(mv =>
          mv.updateROIProperties({
            uid: roiAnnotation.uid,
            properties: { label },
          })
        );
    }

    this._broadcastEvent(EVENTS.RELABEL, {
      roiAnnotation,
      deleteCallback: () => this.removeAnnotation(roiAnnotation),
      successCallback: onRelabel,
      newAnnotation,
    });
  }

  /**
   * Triggers the deletion process for the given RoiAnnotation instance, by
   * publishing the DELETE event to notify the subscribers
   *
   * @param {RoiAnnotation} roiAnnotation The instance to be deleted
   */
  triggerDelete(roiAnnotation) {
    this._broadcastEvent(EVENTS.DELETE, roiAnnotation);
  }

  /**
   * Set ROI style for all managed viewers
   *
   * @param {string} uid The ROI uid that will be styled
   * @param {object} styleOptions - Style options
   * @param {object*} styleOptions.stroke - Style options for the outline of the geometry
   * @param {number[]} styleOptions.stroke.color - RGBA color of the outline
   * @param {number} styleOptions.stroke.width - Width of the outline
   * @param {object*} styleOptions.fill - Style options for body the geometry
   * @param {number[]} styleOptions.fill.color - RGBA color of the body
   * @param {object*} styleOptions.image - Style options for image
   */
  setROIStyle(uid, styleOptions) {
    const annotation = this.getAnnotation(uid);
    if (annotation) {
      this.viewersForDisplaySet(annotation.displaySetId).forEach(mv =>
        mv.setROIStyle(uid, styleOptions)
      );
    }
  }

  /**
   * Get all managed viewers
   *
   * @returns {Array} managedViewers
   */
  getAllManagedViewers() {
    return Array.from(this.managedViewers);
  }
}

export { EVENTS };
