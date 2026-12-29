import type { RunCommand } from '../../types/Command';
import React from 'react';

/**
 * Type definitions for toolbar sections
 */
export type ToolbarSections = {
  primary: string;
  secondary: string;
  viewportActionMenu: {
    topLeft: string;
    topRight: string;
    bottomLeft: string;
    bottomRight: string;
  };
};

export type EvaluatePublic =
  | string
  | EvaluateFunction
  | EvaluateObject
  | (string | EvaluateFunction | EvaluateObject)[];

export type EvaluateFunction = (props: Record<string, unknown>) => {
  disabled?: boolean;
  disabledText?: string;
  className?: string;
};

export type EvaluateObject = {
  name: string;
  // Allow any additional properties
  [key: string]: unknown;
};

type ButtonOptionContext = {
  options: ButtonOptions[];
  value: ButtonOptions['value'];
  commandsManager: AppTypes.CommandsManager;
  servicesManager: AppTypes.ServicesManager;
};

export type ButtonOptions = {
  id: string;
  type: 'range' | 'radio' | 'double-range' | 'custom' | 'switch' | 'checkbox' | 'select' | 'button';
  name?: string;
  tooltip?: string;
  min?: number;
  max?: number;
  step?: number;
  allowTypedExpansion?: boolean;
  value?: number | number[] | string | boolean;
  values?: Array<{ id?: string; value: string; label: string }>;
  commands?: RunCommand | ((context: ButtonOptionContext) => unknown);
  condition?: (props: Pick<ButtonOptionContext, 'options'>) => boolean;
  children?: React.ReactNode | (() => React.ReactNode);
  options?: Array<{ value: string; label: string }>;
  explicitRunOnly?: boolean;
  optionComponent?: React.ComponentType;
};

export type ButtonProps = {
  // The registration id belongs to Button. A list, layout selector or title
  // entry can provide its own presentation without an icon or label.
  id?: string;
  icon?: string;
  label?: string;
  title?: string;
  subtitle?: string;
  type?: string;
  rows?: number;
  columns?: number;
  isLocked?: boolean;
  isVisible?: boolean;
  visible?: boolean;
  disabledText?: string;
  evaluateProps?: Record<string, unknown>;
  items?: ButtonProps[];
  tooltip?: string;
  commands?: RunCommand;
  disabled?: boolean;
  className?: string;
  evaluate?: EvaluatePublic;
  listeners?: Record<string, RunCommand>;
  /** A toolbar module id selects a custom options component. */
  options?: ButtonOptions[] | string | React.ComponentType;
  buttonSection?: string | boolean;
  isActive?: boolean;
};

export type Button = {
  id: string;
  props: ButtonProps;
  // button ui type (e.g. 'ohif.splitButton', 'ohif.radioGroup')
  // extensions can provide custom components for these types
  uiType: string;
  component?: React.ComponentType<any>;
};
