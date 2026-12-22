// AppTypes is the global namespace of the services. @ohif/core declares it,
// and each extension adds its services: importing anything of
// @ohif/extension-cornerstone gives AppTypes.Services its
// cornerstoneViewportService.
import { createDefaultDisplaySet, utils, type Types } from '@ohif/core';
import type {
  ViewportAssignmentInput,
  ViewportLifecycleState,
  ViewportRequestResult,
  ViewportStatus,
} from '@ohif/extension-cornerstone/types';
import type { Equal, Expect, IsNotAny } from './assert';

// The services guide shows this call.
export async function showInPane(servicesManager: AppTypes.ServicesManager, viewportId: string) {
  const { cornerstoneViewportService, viewportGridService, displaySetService } =
    servicesManager.services;
  const pane = viewportGridService.getState().viewports.get(viewportId);
  const input: ViewportAssignmentInput = {
    assignment: pane?.assignment,
    displaySets: displaySetService.getActiveDisplaySets(),
    viewportOptions: pane?.viewportOptions,
    displaySetOptions: [],
  };
  const result = await cornerstoneViewportService.setViewportAssignment(viewportId, input);
  const state = cornerstoneViewportService.getViewportState(viewportId);
  return { result, state };
}

type Shown = Awaited<ReturnType<typeof showInPane>>;
type Services = AppTypes.Services;

export type CheckServices = [
  Expect<IsNotAny<Services['cornerstoneViewportService']>>,
  Expect<Equal<Services['cornerstoneViewportService'], AppTypes.CornerstoneViewportService>>,
  Expect<IsNotAny<Services['viewportGridService']>>,
  Expect<Equal<Shown['result'], ViewportRequestResult>>,
  Expect<
    Equal<
      ReturnType<AppTypes.CornerstoneViewportService['getViewportState']>,
      ViewportLifecycleState | undefined
    >
  >,
  Expect<Equal<Shown['state']['status'], ViewportStatus>>,
  Expect<Equal<Shown['state']['viewportId'], string>>,
];

// A standalone plugin can request an extra cell without owning a layout cache.
export function showPair(services: AppTypes.ServicesManager['services']) {
  services.viewportGridService.resizeLayout({
    numRows: 1,
    numCols: 2,
    createViewport: services.hangingProtocolService.createViewportMatcher(),
  });
}

// The props of a viewport component in the grid.
type HostProps = AppTypes.ViewportGrid.HostProps;

export function ExampleHost({ displaySets, viewportId, onViewportReady }: HostProps) {
  onViewportReady();
  return `${viewportId}: ${displaySets.map(displaySet => displaySet.displaySetInstanceUID)}`;
}

export type CheckHostProps = [
  Expect<IsNotAny<HostProps>>,
  Expect<Equal<HostProps['viewportId'], string>>,
  Expect<Equal<HostProps['displaySets'], Types.DisplaySet[]>>,
  Expect<Equal<HostProps['onViewportReady'], () => void>>,
  Expect<Equal<HostProps['viewportOptions'], AppTypes.ViewportGrid.GridViewportOptions>>,
  Expect<Equal<NonNullable<HostProps['assignment']>, AppTypes.ViewportGrid.PaneAssignment>>,
];

export function reviewAssignment(
  viewportId: string,
  source: string,
  overlay: string
): AppTypes.ViewportGrid.PaneAssignment {
  return {
    viewportId,
    source,
    layers: [
      { displaySetId: overlay, appearance: { opacity: 0.4, voiRange: { lower: 0, upper: 5 } } },
    ],
    view: { orientation: 'coronal', initialViewReference: { dimensionGroupNumber: 2 } },
    display: {
      editing: false,
      collections: { original: 'view' },
      scope: {
        annotation: { ohifEligible: true, dimensionGroup: 'same' },
        exclude: [{ segmentationId: 'lesions', segmentIndex: 3 }],
      },
    },
  };
}

/** A plugin can extend an image group without its own list or growth hook. */
export function configureDisplaySets(service: AppTypes.CustomizationService) {
  const configuration: AppTypes.Customizations['useMetadataDisplaySet'] = {
    displaySetRuleOrder: ['images'],
    createDisplaySetFromGroup(group, options) {
      return createDefaultDisplaySet(group, options, (record, { orderInstances }) => {
        orderInstances(list =>
          utils.sortImageInstances(list, {
            isReconstructable: record.isReconstructable,
            criteria: service.getCustomization('instanceSortingCriteria'),
          })
        );
      });
    },
  };
  service.setCustomizations({ useMetadataDisplaySet: configuration }, service.Scope.Default);
  return service.getCustomization('useMetadataDisplaySet')?.displaySetRuleOrder;
}

export type CheckRuleOrder = Expect<
  Equal<ReturnType<typeof configureDisplaySets>, string[] | undefined>
>;
