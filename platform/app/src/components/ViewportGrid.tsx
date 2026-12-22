import React from 'react';
import { useSystem } from '@ohif/core';
import { useTranslation } from 'react-i18next';
import { ViewportGrid, ViewportPane, useViewportGrid } from '@ohif/ui-next';
import EmptyViewport from './EmptyViewport';
import ViewportGridPaneStatus from './ViewportGridPaneStatus';
import { useAppConfig } from '@state';

function ViewerViewportGrid(props: AppTypes.ViewportGrid.Props) {
  const { servicesManager, viewportComponents = [] } = props;
  const { extensionManager } = useSystem();
  const dataSource = extensionManager.getActiveDataSourceOrNull();
  const [viewportGrid, viewportGridService] = useViewportGrid();
  const [appConfig] = useAppConfig();

  const { layout, activeViewportId, viewports, isHangingProtocolLayout } = viewportGrid;
  const { numCols, numRows } = layout;

  const { uiNotificationService, customizationService } = servicesManager.services;

  /**
   * A display set dropped on a pane opens there, through the grid: a series
   * shows in the pane (and in the panes of the protocol that show the same
   * selector), a SEG, an RTSTRUCT or a measurement SR shows on the series it
   * references, and a parametric map draws over it. The pane shows the load,
   * a failure and a choice of series itself.
   */
  const onDropHandler = async (viewportId, { displaySetInstanceUID }) => {
    if (!displaySetInstanceUID) {
      return;
    }
    const customOnDropHandler = customizationService.getCustomization('customOnDropHandler');
    const openDisplaySet = async () => {
      const result = await customOnDropHandler?.({
        ...props,
        dataSource,
        servicesManager,
        viewportId,
        displaySetInstanceUID,
        appConfig,
      });
      if (!result?.handled) {
        const opened = await viewportGridService.open(viewportId, displaySetInstanceUID);
        if (opened.status === 'rejected') {
          uiNotificationService.show({
            title: 'Drag and Drop',
            message:
              opened.code === 'MISMATCH'
                ? 'The selected display sets could not be added to the viewport due to a mismatch in the Hanging Protocol rules.'
                : opened.reason,
            type: 'error',
            duration: 3000,
          });
        }
      }
    };
    await openDisplaySet().catch(error => {
      console.warn('Drop of a display set failed', error);
    });
    viewportGridService.publishViewportOnDropHandled({ displaySetInstanceUID });
  };

  if (!numRows || !numCols) {
    return null;
  }

  const panes = Array.from(viewports.values()).slice(0, numRows * numCols);
  return (
    <div className="border-input h-[calc(100%-0.25rem)] w-full border">
      <ViewportGrid>
        {panes.map(paneMetadata => {
          const {
            viewportOptions,
            x: viewportX,
            y: viewportY,
            width: viewportWidth,
            height: viewportHeight,
            viewportLabel,
          } = paneMetadata;

          const viewportId = viewportOptions.viewportId;
          const isActive = activeViewportId === viewportId;

          const onInteractionHandler = event => {
            if (isActive) {
              return;
            }

            if (event && (appConfig?.activateViewportBeforeInteraction ?? true)) {
              event.preventDefault();
              event.stopPropagation();
            }

            viewportGridService.setActiveViewportId(viewportId);
          };

          const border = '1px solid hsl(var(--input))';
          return (
            <ViewportPane
              key={viewportId}
              acceptDropsFor="displayset"
              onDrop={onDropHandler.bind(null, viewportId)}
              onInteraction={onInteractionHandler}
              customStyle={{
                position: 'absolute',
                top: viewportY * 100 + '%',
                left: viewportX * 100 + '%',
                width: viewportWidth * 100 + '%',
                height: viewportHeight * 100 + '%',
                borderRight: viewportX + viewportWidth < 0.99 ? border : undefined,
                borderBottom: viewportY + viewportHeight < 0.99 ? border : undefined,
              }}
              isActive={isActive}
            >
              <div
                data-cy="viewport-pane"
                data-is-active={isActive}
                className="flex h-full w-full min-w-[5px] flex-col"
              >
                <PaneContent
                  pane={paneMetadata}
                  viewportComponents={viewportComponents}
                  viewportLabel={viewports.size > 1 ? viewportLabel : ''}
                  dataSource={dataSource}
                  isHangingProtocolLayout={isHangingProtocolLayout}
                />
              </div>
              <ViewportGridPaneStatus
                viewportId={viewportId}
                servicesManager={servicesManager}
              />
            </ViewportPane>
          );
        })}
      </ViewportGrid>
    </div>
  );
}

// Focus, drag feedback and other panes' loading state belong to the grid shell.
// Keep the host's input references stable until this pane actually changes.
function PaneContent({
  pane,
  viewportComponents,
  viewportLabel,
  dataSource,
  isHangingProtocolLayout,
}: {
  pane: AppTypes.ViewportGrid.Viewport;
  viewportComponents: AppTypes.ViewportGrid.HostModule[];
  viewportLabel: string;
  dataSource: unknown;
  isHangingProtocolLayout: boolean;
}) {
  const { servicesManager } = useSystem();
  const { displaySetService, customizationService, viewportGridService } = servicesManager.services;
  const { viewportId, viewportOptions, displaySetOptions, displaySetInstanceUIDs, assignment } =
    pane;
  // Only the source can choose a host. Never promote an overlay if its
  // source leaves the catalog while the layout is being restored.
  const displaySets = displaySetInstanceUIDs.map(id => displaySetService.getDisplaySetByUID(id));
  const source = displaySets[0];
  const component = source
    ? getSourceComponent(source, viewportComponents)
    : customizationService.getCustomization('viewportGrid.emptyViewport') || EmptyViewport;
  return React.createElement(component, {
    displaySets: source ? displaySets.filter(Boolean) : [],
    assignment,
    viewportLabel,
    viewportId,
    dataSource,
    viewportOptions,
    displaySetOptions,
    isHangingProtocolLayout,
    onViewportReady: () => viewportGridService.markViewportReady(viewportId, assignment),
  });
}

function getSourceComponent(
  source: AppTypes.DisplaySet,
  components: AppTypes.ViewportGrid.HostModule[]
) {
  if (source.unsupported) {
    return UnsupportedViewport;
  }
  return (
    components.find(entry => entry.displaySetsToDisplay.includes(source.SOPClassHandlerId))
      ?.component ?? UnsupportedViewport
  );
}

function UnsupportedViewport({ onViewportReady }: { onViewportReady?: () => void }) {
  const { t } = useTranslation('Messages');
  React.useEffect(() => {
    onViewportReady?.();
  }, [onViewportReady]);
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center text-white"
    >
      {t('13')}
    </div>
  );
}

export default ViewerViewportGrid;
