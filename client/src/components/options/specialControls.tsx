/**
 * The options of a task that have a control of their own: one that stands in the place of the usual field, or a button beside the choices. One more is a file in this
 * folder and a line here. The editor knows none of them by name: it hands each what it asks for, and saves what comes back.
 */
import { lazy, type ComponentType, type ReactNode } from 'react';
import { cookingOptionKind } from '@/records/cookingOption';
import type { InputItem } from '@/types/interface';
import { CastAimResetButton } from './CastAimResetButton';
import { castWater } from './castWater';
import { DirectMLDevicePicker } from './DirectMLDevicePicker';
import { FlickResetButton } from './FlickResetButton';
import { MovementStepsEditor } from './MovementStepsEditor';

/** What a control in the place of a field gets. The option has this one field, so what the option is called stands beside it */
export interface FieldControlProps {
  field: InputItem;
  /** The name with its icon and its hints, ready to be shown, and the same in plain words */
  label: ReactNode;
  ariaLabel: string;
  value: string;
  /** What to say when the value will not do (`pattern_msg` of the field) */
  error: string;
  disabled: boolean;
  /** What the agent will get for the node of this option, with the other options of the task as they are now */
  params: () => Record<string, unknown>;
  onChange: (value: string) => void;
}

/** What a button beside the choices gets: which option it is, and which case is chosen now */
export interface ChoiceControlProps {
  optionKey: string;
  selected: string;
  disabled: boolean;
}

interface FieldControl {
  /** Which options it is for. `global`: the setting for all tasks, not the option of one */
  fits: (option: { key: string; field: InputItem; global: boolean }) => boolean;
  Control: ComponentType<FieldControlProps>;
}

interface ChoiceControl {
  fits: (option: { key: string; selected: string }) => boolean;
  Control: ComponentType<ChoiceControlProps>;
}

// It brings the recipes and the ingredients along, so it is loaded when one is shown
const CookingPlanOptionEditor = lazy(() => import('./CookingPlanOptionEditor').then((module) => ({ default: module.CookingPlanOptionEditor })));

export const FIELD_CONTROLS: readonly FieldControl[] = [
  { fits: ({ field }) => cookingOptionKind(field) !== null, Control: CookingPlanOptionEditor },
  { fits: ({ field }) => field.input_type === 'movement_steps', Control: MovementStepsEditor },
  { fits: ({ key, global }) => global && key === 'DirectMLDevice', Control: DirectMLDevicePicker },
];

export const CHOICE_CONTROLS: readonly ChoiceControl[] = [
  { fits: ({ key, selected }) => castWater(key) !== null && ['flick_cast', 'predictive_flick', 'adaptive_flick'].includes(selected), Control: FlickResetButton },
  { fits: ({ key, selected }) => castWater(key) !== null && selected === 'independent_reticle', Control: CastAimResetButton },
];
