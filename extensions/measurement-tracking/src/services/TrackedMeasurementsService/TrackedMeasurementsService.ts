import { PubSubService } from '@ohif/core';
import { trackedEditableFilter } from '../../contexts/TrackedMeasurementsContext/structuredReports';
import { id } from '../../id';

const EVENTS = {
  TRACKED_SERIES_CHANGED: 'event::trackedmeasurements:trackedserieschanged',
  SERIES_ADDED: 'event::trackedmeasurements:seriesadded',
  SERIES_REMOVED: 'event::trackedmeasurements:seriesremoved',
  TRACKING_ENABLED: 'event::trackedmeasurements:trackingenabled',
  TRACKING_DISABLED: 'event::trackedmeasurements:trackingdisabled',
};

/**
 * Drawings that no report stores: a calibration line becomes a calibration, and
 * the ultrasound panel exports its lines as JSON.
 */
const NOT_FOR_REPORTS = new Set(['CalibrationLine', 'UltrasoundPleuraBLineTool']);

/**
 * Service class for accessing tracked measurements data.
 * This service provides a robust way to access tracked series information
 * from anywhere in the application, including outside of React components.
 */
export class TrackedMeasurementsService extends PubSubService {
  public static readonly REGISTRATION = {
    name: 'trackedMeasurementsService',
    altName: 'TrackedMeasurementsService',
    create: ({ servicesManager }: withAppTypes) => {
      return new TrackedMeasurementsService(servicesManager);
    },
  };

  private _trackedSeries: string[] = [];
  private _trackedDrawings: Parameters<typeof trackedEditableFilter>[0] = {};

  constructor(private readonly _servicesManager: AppTypes.ServicesManager) {
    super(EVENTS);
  }

  /**
   * Updates the study and the series whose drawings the user tracks. The tracked
   * series can come from a loaded report instead; these never do.
   */
  public updateTrackedDrawings(drawings: Parameters<typeof trackedEditableFilter>[0]): void {
    this._trackedDrawings = drawings;
  }

  /**
   * Whether leaving the viewer would lose a tracked drawing. The working copy of
   * a loaded report answers for its own findings.
   */
  public hasUnsavedChanges(): boolean {
    if (!this._trackedDrawings.trackedSeries?.length) {
      return false;
    }
    const { measurementService, panelService } = this._servicesManager.services;
    // The tracking context runs in every mode once this extension has loaded. Only
    // a mode that shows its panels lets users see and save what they track.
    const isTrackingMode = Object.values(panelService.PanelPosition).some(position =>
      panelService.getPanels(position).some(panel => panel.id.startsWith(`${id}.`))
    );
    const isTracked = trackedEditableFilter(this._trackedDrawings);
    return (
      isTrackingMode &&
      measurementService.getMeasurements(
        measurement =>
          measurement.isDirty &&
          isTracked(measurement) &&
          !NOT_FOR_REPORTS.has(measurement.toolName)
      ).length > 0
    );
  }

  public onModeExit(): void {
    this._trackedDrawings = {};
    this._trackedSeries = [];
  }

  /**
   * Updates the tracked series and notifies subscribers
   * @param trackedSeries Array of series UIDs being tracked
   */
  public updateTrackedSeries(trackedSeries: string[]): void {
    if (!trackedSeries) {
      trackedSeries = [];
    }

    const hasChanged =
      this._trackedSeries.length !== trackedSeries.length ||
      this._trackedSeries.some((seriesUID, index) => seriesUID !== trackedSeries[index]);

    if (hasChanged) {
      const oldSeries = [...this._trackedSeries];
      this._trackedSeries = [...trackedSeries];

      const wasEmpty = oldSeries.length === 0;
      const isEmpty = trackedSeries.length === 0;

      if (wasEmpty && !isEmpty) {
        this._broadcastEvent(EVENTS.TRACKING_ENABLED, {
          trackedSeries: this.getTrackedSeries(),
        });
      } else if (!wasEmpty && isEmpty) {
        this._broadcastEvent(EVENTS.TRACKING_DISABLED, {
          trackedSeries: this.getTrackedSeries(),
        });
      }

      this._broadcastEvent(EVENTS.TRACKED_SERIES_CHANGED, {
        trackedSeries: this.getTrackedSeries(),
      });
    }
  }

  /**
   * Adds a single series to tracking
   * @param seriesInstanceUID Series instance UID to add to tracking
   */
  public addTrackedSeries(seriesInstanceUID: string): void {
    if (!seriesInstanceUID || this.isSeriesTracked(seriesInstanceUID)) {
      return;
    }

    const wasEmpty = this._trackedSeries.length === 0;
    this._trackedSeries = [...this._trackedSeries, seriesInstanceUID];

    this._broadcastEvent(EVENTS.SERIES_ADDED, {
      seriesInstanceUID,
      trackedSeries: this.getTrackedSeries(),
    });

    if (wasEmpty) {
      this._broadcastEvent(EVENTS.TRACKING_ENABLED, {
        trackedSeries: this.getTrackedSeries(),
      });
    }

    this._broadcastEvent(EVENTS.TRACKED_SERIES_CHANGED, {
      trackedSeries: this.getTrackedSeries(),
    });
  }

  /**
   * Removes a single series from tracking
   * @param seriesInstanceUID Series instance UID to remove from tracking
   */
  public removeTrackedSeries(seriesInstanceUID: string): void {
    if (!seriesInstanceUID || !this.isSeriesTracked(seriesInstanceUID)) {
      return;
    }

    this._trackedSeries = this._trackedSeries.filter(uid => uid !== seriesInstanceUID);

    this._broadcastEvent(EVENTS.SERIES_REMOVED, {
      seriesInstanceUID,
      trackedSeries: this.getTrackedSeries(),
    });

    if (this._trackedSeries.length === 0) {
      this._broadcastEvent(EVENTS.TRACKING_DISABLED, {
        trackedSeries: this.getTrackedSeries(),
      });
    }

    this._broadcastEvent(EVENTS.TRACKED_SERIES_CHANGED, {
      trackedSeries: this.getTrackedSeries(),
    });
  }

  /**
   * Retrieves the currently tracked series
   * @returns Array of series UIDs being tracked
   */
  public getTrackedSeries(): string[] {
    return [...this._trackedSeries];
  }

  /**
   * Checks if a specific series is being tracked
   * @param seriesInstanceUID Series instance UID to check
   * @returns boolean indicating if series is tracked
   */
  public isSeriesTracked(seriesInstanceUID: string): boolean {
    return this._trackedSeries.includes(seriesInstanceUID);
  }

  /**
   * Resets the service state
   */
  public reset(): void {
    this._trackedDrawings = {};
    const wasTracking = this._trackedSeries.length > 0;
    this._trackedSeries = [];

    if (wasTracking) {
      this._broadcastEvent(EVENTS.TRACKING_DISABLED, {
        trackedSeries: [],
      });

      this._broadcastEvent(EVENTS.TRACKED_SERIES_CHANGED, {
        trackedSeries: [],
      });
    }

    super.reset();
  }

  /**
   * Checks if any series are being tracked
   * @returns boolean indicating if tracking is active
   */
  public isTrackingEnabled(): boolean {
    return this._trackedSeries.length > 0;
  }
}

export default TrackedMeasurementsService;
