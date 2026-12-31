import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHOICE_CONTROLS, FIELD_CONTROLS } from '@/components/options/specialControls';
import type { OptionDefinition } from '@/types/interface';

/** The options that the tasks and the settings of this program have */
const options = ['../options', '../tasks'].flatMap((folder) => (readdirSync(folder) as string[]).filter((file) => file.endsWith('.json')).flatMap((file) =>
  Object.entries((JSON.parse(readFileSync(`${folder}/${file}`, 'utf8')) as { option?: Record<string, OptionDefinition> }).option ?? {})));

const fields = options.flatMap(([key, option]) => (option.type === 'input' && option.inputs.length === 1 ? [false, true].map((global) => ({ key, field: option.inputs[0], global })) : []));
const choices = options.flatMap(([key, option]) => ('cases' in option ? option.cases.map(({ name }) => ({ key, selected: name })) : []));

describe('the options with a control of their own', () => {
  it('are options that there are', () => {
    // A control waits for its option by name. After the option got another one, the player finds a line of JSON there, or no button
    expect(FIELD_CONTROLS.map(({ fits }) => fields.some(fits))).toEqual(FIELD_CONTROLS.map(() => true));
    expect(CHOICE_CONTROLS.map(({ fits }) => choices.some(fits))).toEqual(CHOICE_CONTROLS.map(() => true));
  });

  it('have one each, and most options have none', () => {
    const controls = [...fields.map((field) => FIELD_CONTROLS.filter(({ fits }) => fits(field)).length), ...choices.map((choice) => CHOICE_CONTROLS.filter(({ fits }) => fits(choice)).length)];
    expect(controls.filter((count) => count > 1)).toEqual([]);
    expect(controls.filter((count) => count === 0).length).toBeGreaterThan(controls.length / 2);
  });
});
