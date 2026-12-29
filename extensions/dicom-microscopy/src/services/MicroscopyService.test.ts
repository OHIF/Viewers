import MicroscopyService from './MicroscopyService';

describe('MicroscopyService.toggleROIsVisibility', () => {
  function createService() {
    const service = new MicroscopyService({
      servicesManager: {},
      extensionManager: { appConfig: {} },
    });
    const managedViewer = { hideROIs: jest.fn(), showROIs: jest.fn() };
    service.managedViewers.add(managedViewer as never);
    return { service, managedViewer };
  }

  it('hides the ROIs of the managed viewers on the first toggle', () => {
    const { service, managedViewer } = createService();

    service.toggleROIsVisibility();

    expect(managedViewer.hideROIs).toHaveBeenCalledTimes(1);
    expect(managedViewer.showROIs).not.toHaveBeenCalled();
    expect(service.isROIsVisible).toBe(false);
  });

  it('shows the ROIs of the managed viewers again on the second toggle', () => {
    const { service, managedViewer } = createService();

    service.toggleROIsVisibility();
    service.toggleROIsVisibility();

    expect(managedViewer.hideROIs).toHaveBeenCalledTimes(1);
    expect(managedViewer.showROIs).toHaveBeenCalledTimes(1);
    expect(service.isROIsVisible).toBe(true);
  });
});

describe('MicroscopyService.onModeExit', () => {
  it('ends the session: no viewer, subscription, annotation or interaction stays', () => {
    const service = new MicroscopyService({
      servicesManager: {},
      extensionManager: { appConfig: {} },
    });
    const unsubscribe = jest.fn();
    const managedViewer = {
      destroy: jest.fn(),
      hideROIs: jest.fn(),
      activateInteractions: jest.fn(),
      _roiAddedSubscription: { unsubscribe },
      _roiModifiedSubscription: { unsubscribe },
      _roiRemovedSubscription: { unsubscribe },
      _roiUpdatedSubscription: { unsubscribe },
      _roiSelectedSubscription: { unsubscribe },
    };
    const annotation = { uid: 'roi-1', destroy: jest.fn() };
    service.managedViewers.add(managedViewer as never);
    service.annotations['roi-1'] = annotation;
    service.roiUids.add('roi-1');
    service.selectedAnnotation = annotation;
    service.pendingFocus = true;
    service.toggleROIsVisibility();
    service.activateInteractions([['draw', { geometryType: 'line' }]]);

    service.onModeExit();

    expect(annotation.destroy).toHaveBeenCalledTimes(1);
    expect(managedViewer.destroy).toHaveBeenCalledTimes(1);
    service.removeViewer(managedViewer as never);
    expect(managedViewer.destroy).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(5);
    expect(service.managedViewers.size).toBe(0);
    expect(service.getAnnotations()).toEqual([]);
    expect(service.roiUids.size).toBe(0);
    expect(service.getSelectedAnnotation()).toBeNull();
    expect(service.pendingFocus).toBe(false);
    expect(service.isROIsVisible).toBe(true);
    expect(service.getActiveInteractions()).toBeUndefined();
  });
});

describe('MicroscopyService slide ownership', () => {
  function createSession() {
    const service = new MicroscopyService({
      servicesManager: {},
      extensionManager: { appConfig: {} },
    });
    const open = (pane: string, displaySetInstanceUID: string, readOnly = false) => {
      const element = document.createElement('div');
      const viewer = {
        addROI: jest.fn(),
        removeROI: jest.fn(),
        removeAllROIs: jest.fn(),
        setROIStyle: jest.fn(),
        fitBounds: jest.fn(),
        setViewState: jest.fn(),
        cleanup: jest.fn(),
        activateModifyInteraction: jest.fn(),
        deactivateModifyInteraction: jest.fn(),
        activateDragPanInteraction: jest.fn(),
        activateDragZoomInteraction: jest.fn(),
        deactivateDrawInteraction: jest.fn(),
        deactivateTranslateInteraction: jest.fn(),
        deactivateSnapInteraction: jest.fn(),
        deactivateSelectInteraction: jest.fn(),
      };
      const managed = service.addViewer(viewer, pane, element, {
        displaySetInstanceUID,
        isOverlayDisplaySet: readOnly,
      } as AppTypes.DisplaySet);
      const send = (name, payload) =>
        element.dispatchEvent(
          new CustomEvent('dicommicroscopyviewer_roi_' + name, { detail: { payload } })
        );
      return { viewer, managed, send };
    };
    return { service, open };
  }

  const region = {
    uid: 'line',
    scoord3d: {
      graphicType: 'POLYLINE',
      graphicData: [
        [5, 4, 0],
        [1, 4, 0],
      ],
    },
  };

  it('syncs just the same slide, restores on remount and uses the selected event alone', () => {
    const { service, open } = createSession();
    const left = open('left', 'slide');
    const peer = open('peer', 'slide');
    const other = open('other', 'other-slide');
    left.send('added', region);
    const drawn = service.getAnnotation('line');

    expect(service.getSelectedAnnotation()).toBeNull();
    expect(peer.viewer.addROI).toHaveBeenCalledWith(region, expect.anything());
    expect(other.viewer.addROI).not.toHaveBeenCalled();
    expect(service.getAnnotationsForDisplaySet('other-slide')).toEqual([]);
    other.send('selected', region);
    expect(service.getSelectedAnnotation()).toBeNull();
    peer.send('selected', region);
    expect(service.getSelectedAnnotation()).toBe(drawn);
    service.focusAnnotation(drawn, 'peer');
    expect(peer.viewer.fitBounds).toHaveBeenCalledWith([
      [0, 3],
      [6, 5],
    ]);
    expect(left.viewer.fitBounds).not.toHaveBeenCalled();

    const again = open('left', 'slide');
    expect(again.viewer.addROI).toHaveBeenCalledWith(region, expect.anything());
    expect(left.viewer.cleanup).toHaveBeenCalledTimes(1);
    left.send('removed', region);
    other.send('removed', region);
    expect(service.getAnnotation('line')).toBe(drawn);
    service.onModeExit();
  });

  it('can select and focus a stored ROI without enabling modification or deletion', () => {
    const { service, open } = createSession();
    const report = open('report-pane', 'report', true);
    const slide = open('source-pane', 'source');
    const ellipse = {
      uid: 'roi',
      scoord3d: {
        graphicType: 'ELLIPSE',
        graphicData: [
          [1, 0],
          [-1, 0],
          [0, 2],
          [0, -2],
        ],
      },
    };
    report.managed.addRoiGraphicWithLabel(ellipse, 'Original');
    const stored = service.getAnnotation('roi');
    expect(stored.getArea()).toBeCloseTo(2 * Math.PI);
    expect(report.viewer.activateModifyInteraction).not.toHaveBeenCalled();
    expect(slide.viewer.activateModifyInteraction).toHaveBeenCalled();
    expect(slide.viewer.addROI).not.toHaveBeenCalled();
    report.send('modified', { ...region, uid: 'roi' });
    service.removeAnnotation(stored);
    expect(report.viewer.removeROI).not.toHaveBeenCalled();
    expect(service.getAnnotation('roi').roiGraphic).toBe(ellipse);
    report.send('selected', ellipse);
    expect(service.getSelectedAnnotation()).toBe(stored);
    service.focusAnnotation(stored, 'report-pane');
    expect(report.viewer.fitBounds).toHaveBeenCalled();
    service.onModeExit();
  });
});
