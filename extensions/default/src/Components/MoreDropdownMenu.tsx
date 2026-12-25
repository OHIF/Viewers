import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  Icons,
  Button,
} from '@ohif/ui-next';
import { useSystem } from '@ohif/core';

type MenuItem = {
  id: string;
  label: string;
  iconName?: string;
  onClick: (props: Record<string, unknown>) => void;
};

function DefaultMenuItem({ item, ...props }: { item: MenuItem }) {
  return (
    <DropdownMenuItem onClick={() => item.onClick(props)}>
      <div className="flex items-center gap-2">
        {item.iconName && <Icons.ByName name={item.iconName} />}
        <span>{item.label}</span>
      </div>
    </DropdownMenuItem>
  );
}

function MenuItems({ items, ...props }: { items: MenuItem[] }) {
  const { servicesManager } = useSystem();
  const { customizationService } = servicesManager.services;
  const MenuItemComponent =
    (customizationService.getCustomization('ohif.menuContent') as React.ComponentType<{
      item: MenuItem;
    }>) ?? DefaultMenuItem;

  return (
    <DropdownMenuContent
      hideWhenDetached
      align="start"
      onClick={e => {
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      {items.map((item, index) =>
        React.createElement(MenuItemComponent, {
          key: item.id || index,
          item,
          ...props,
        })
      )}
    </DropdownMenuContent>
  );
}

/**
 * Render the menu as a component. Calling a factory from a cached render
 * expression would make its useSystem hook conditional.
 */
export default function MoreDropdownMenu({
  menuItemsKey,
  getMenuItems: Items = MenuItems,
  ...props
}: {
  menuItemsKey: string;
  getMenuItems?: React.ComponentType<{
    items: MenuItem[];
    commandsManager: AppTypes.CommandsManager;
    servicesManager: AppTypes.ServicesManager;
  }>;
}) {
  const { servicesManager, commandsManager } = useSystem();
  const items = servicesManager.services.customizationService.getCustomization(menuItemsKey);
  if (!Array.isArray(items) || !items.length) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="hidden group-hover:inline-flex data-[state=open]:inline-flex"
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <Icons.More />
        </Button>
      </DropdownMenuTrigger>
      <Items
        {...props}
        commandsManager={commandsManager}
        servicesManager={servicesManager}
        items={items}
      />
    </DropdownMenu>
  );
}
