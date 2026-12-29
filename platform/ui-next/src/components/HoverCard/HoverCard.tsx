import * as React from 'react';
import * as HoverCardPrimitive from '@radix-ui/react-hover-card';

import { cn } from '../../lib/utils';

/** True after Escape, until the pointer or the focus comes to the trigger again. */
const DismissedContext = React.createContext<React.RefObject<boolean>>({ current: false });

/**
 * Radix opens the card with a timer that starts each time the pointer enters the trigger or the
 * card. Escape closes the card but does not stop that timer, so the card could open again on its
 * own, and stay open with the pointer elsewhere. This root ignores such a late opening.
 */
const HoverCard = ({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root>) => {
  const dismissedRef = React.useRef(false);
  const [openState, setOpenState] = React.useState(defaultOpen);

  const handleOpenChange = (open: boolean) => {
    if (open && dismissedRef.current) {
      return;
    }
    setOpenState(open);
    onOpenChange?.(open);
  };

  return (
    <DismissedContext.Provider value={dismissedRef}>
      <HoverCardPrimitive.Root
        {...props}
        open={openProp ?? openState}
        onOpenChange={handleOpenChange}
      />
    </DismissedContext.Provider>
  );
};

const HoverCardTrigger = ({
  onPointerEnter,
  onFocus,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) => {
  const dismissedRef = React.useContext(DismissedContext);
  return (
    <HoverCardPrimitive.Trigger
      onPointerEnter={event => {
        dismissedRef.current = false;
        onPointerEnter?.(event);
      }}
      onFocus={event => {
        dismissedRef.current = false;
        onFocus?.(event);
      }}
      {...props}
    />
  );
};

const HoverCardContent = ({
  className,
  align = 'center',
  sideOffset = 4,
  onEscapeKeyDown,
  ref,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) => {
  const dismissedRef = React.useContext(DismissedContext);
  return (
    <HoverCardPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      onEscapeKeyDown={event => {
        onEscapeKeyDown?.(event);
        dismissedRef.current = !event.defaultPrevented;
      }}
      className={cn(
        'bg-muted text-muted-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 border-input z-50 w-64 rounded-md border p-4 shadow-md outline-none',
        className
      )}
      {...props}
    />
  );
};
HoverCardContent.displayName = HoverCardPrimitive.Content.displayName;

export { HoverCard, HoverCardTrigger, HoverCardContent };
