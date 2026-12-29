import React, { useEffect, useState } from 'react';
import { SidePanel } from '@ohif/ui-next';
import type { Types } from '@ohif/core';

export type SidePanelWithServicesProps = Omit<
  React.ComponentProps<typeof SidePanel>,
  'activeTabIndex' | 'onActiveTabIndexChange'
> & { servicesManager: AppTypes.ServicesManager };

function SidePanelWithServices({
  servicesManager,
  tabs,
  isExpanded,
  onOpen,
  ...props
}: SidePanelWithServicesProps) {
  const { panelService, toolbarService, viewportGridService } = servicesManager.services;
  // Workflow steps may reorder or replace the tabs. A previous slot can now
  // contain an entirely different panel.
  const [selectedId, setSelectedId] = useState<string>();
  const activeTabIndex = Math.max(
    0,
    tabs.findIndex(tab => tab.id === selectedId)
  );
  const activeId = tabs[activeTabIndex]?.id;

  useEffect(() => {
    if (activeId && isExpanded) {
      const { activeViewportId: viewportId } = viewportGridService.getState();
      toolbarService.refreshToolbarState({ viewportId });
    }
  }, [activeId, isExpanded, toolbarService, viewportGridService]);

  useEffect(() => {
    const subscription = panelService.subscribe(
      panelService.EVENTS.ACTIVATE_PANEL,
      ({ panelId, forceActive }: Types.ActivatePanelEvent) => {
        if ((!isExpanded && !forceActive) || !tabs.some(tab => tab.id === panelId)) {
          return;
        }
        setSelectedId(panelId);
        if (!isExpanded) {
          onOpen();
        }
      }
    );
    return () => subscription.unsubscribe();
  }, [tabs, isExpanded, onOpen, panelService]);

  return (
    <SidePanel
      {...props}
      tabs={tabs}
      activeTabIndex={activeTabIndex}
      isExpanded={isExpanded}
      onOpen={onOpen}
      onActiveTabIndexChange={({ activeTabIndex }) => setSelectedId(tabs[activeTabIndex].id)}
    />
  );
}

export default SidePanelWithServices;
