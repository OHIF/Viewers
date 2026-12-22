import React from 'react';
import { cn, Icons, useIconPresentation } from '@ohif/ui-next';
import { useSystem } from '@ohif/core';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import { CONSTANTS, PlanarViewport, Enums } from '@cornerstonejs/core';
import { Popover, PopoverTrigger, PopoverContent, Button, useViewportGrid } from '@ohif/ui-next';

function ViewportOrientationMenu({
  location,
  viewportId,
  isOpen = false,
  onOpen,
  onClose,
  disabled,
  ...props
}: withAppTypes<{
  location?: string;
  viewportId: string;
  isOpen?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
  disabled?: boolean;
}>) {
  const { servicesManager, commandsManager } = useSystem();
  const { toolbarService } = servicesManager.services;
  const { viewport } = useViewportDisplaySets(viewportId);
  const [{ viewports }] = useViewportGrid();
  const { IconContainer, className: iconClassName, containerProps } = useIconPresentation();
  if (!(viewport instanceof PlanarViewport)) {
    return null;
  }
  const orientation =
    viewports.get(viewportId)?.assignment?.view?.orientation ?? viewport.getViewState().orientation;
  const currentOrientation = getPlaneName(orientation);

  const handleOrientationChange = (orientation: string) => {
    commandsManager.runCommand('setViewportOrientation', { viewportId, orientation });
    onClose?.();
  };

  const handleOpenChange = (openState: boolean) => {
    if (openState) {
      onOpen?.();
    } else {
      onClose?.();
    }
  };

  // Get proper alignment and side based on the location using toolbar service
  const { align, side } = toolbarService.getAlignAndSide(Number(location));

  const Icon = React.createElement(getIcon(currentOrientation), { className: iconClassName });
  return (
    <Popover
      open={isOpen}
      onOpenChange={handleOpenChange}
    >
      <PopoverTrigger
        asChild
        className={cn('flex items-center justify-center')}
      >
        <div>
          {IconContainer ? (
            <IconContainer
              disabled={disabled}
              icon="OrientationSwitch"
              {...props}
              {...containerProps}
            >
              {Icon}
            </IconContainer>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              disabled={disabled}
            >
              {Icon}
            </Button>
          )}
        </div>
      </PopoverTrigger>
      <PopoverContent
        className="h-[170px] w-[130px] flex-shrink-0 flex-col items-start rounded p-1"
        align={align}
        side={side}
        style={{ left: 0 }}
      >
        {planes.map(([plane, label]) => (
          <Button
            key={plane}
            variant="ghost"
            className="flex h-7 w-full flex-shrink-0 items-center justify-start self-stretch px-1 py-0"
            data-cy={`orientationMenu-${plane}`}
            disabled={!viewport.canRenderOrientation(plane)}
            onClick={() => handleOrientationChange(plane)}
          >
            <div className="mr-1 flex w-6 items-center justify-start">
              {currentOrientation === plane && <Icons.Checked className="text-primary h-6 w-6" />}
            </div>
            <div className="flex-1 text-left">{label}</div>
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

const planes = [
  [Enums.OrientationAxis.AXIAL, 'Axial'],
  [Enums.OrientationAxis.SAGITTAL, 'Sagittal'],
  [Enums.OrientationAxis.CORONAL, 'Coronal'],
  [Enums.OrientationAxis.ACQUISITION, 'Acquisition'],
  [Enums.OrientationAxis.REFORMAT, 'Reformat'],
] as const;

const NAMED_PLANES = ['axial', 'sagittal', 'coronal'] as const;

/**
 * The menu name of an orientation. A plane given by its vectors, as a jump to
 * a measurement leaves a pane, is the named plane it lies in; another one has
 * no name.
 */
function getPlaneName(orientation: unknown): string | undefined {
  if (typeof orientation === 'string') {
    return orientation.toLowerCase();
  }
  const normal = (orientation as { viewPlaneNormal?: number[] } | undefined)?.viewPlaneNormal;
  if (!Array.isArray(normal)) {
    return Enums.OrientationAxis.ACQUISITION;
  }
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  return NAMED_PLANES.find(name => {
    const [x, y, z] = CONSTANTS.MPR_CAMERA_VALUES[name].viewPlaneNormal;
    return length > 0 && Math.abs(normal[0] * x + normal[1] * y + normal[2] * z) / length > 0.999;
  });
}

const getIcon = (orientationName: string | undefined) => {
  switch (orientationName?.toLowerCase()) {
    case 'axial':
      return Icons.OrientationSwitchA;
    case 'sagittal':
      return Icons.OrientationSwitchS;
    case 'coronal':
      return Icons.OrientationSwitchC;
    case 'reformat':
      return Icons.OrientationSwitchR;
    case 'acquisition':
      return Icons.OrientationSwitch;
    default:
      return Icons.OrientationSwitch;
  }
};

export default ViewportOrientationMenu;
