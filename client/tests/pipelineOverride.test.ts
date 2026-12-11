import { describe, expect, it } from 'vitest';
import type { ProjectInterface, SelectedTask } from '@/types/interface';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';

const testInterface: ProjectInterface = {
  interface_version: 2,
  name: 'MaaPetit',
  controller: [{ name: 'petit_windows', type: 'Win32' }],
  resource: [{ name: 'default', path: ['./resource'], controller: ['petit_windows'] }],
  task: [
    {
      name: 'demo_task',
      entry: 'DemoEntry',
      option: ['TextInputOption', 'HotkeyOption'],
    },
  ],
  option: {
    TextInputOption: {
      type: 'input',
      inputs: [
        { name: 'first', default: '', pipeline_type: 'string' },
        { name: 'second', default: '', pipeline_type: 'string' },
        { name: 'count', default: '0', pipeline_type: 'int' },
        { name: 'flag', default: 'false', pipeline_type: 'bool' },
      ],
      pipeline_override: {
        DemoNode: {
          exact_first: '{first}',
          exact_second: '{second}',
          embedded: 'prefix:{first}:suffix:{second}',
          count: '{count}',
          flag: '{flag}',
        },
      },
    },
    HotkeyOption: {
      type: 'hotkey',
      hotkeys: [{ name: 'skip', default: 'Ctrl+F' }],
      pipeline_override: {
        HotkeyNode: {
          key: '{skip}',
          primary: '{skip.primary}',
          mod1: '{skip.modifier1}',
          mod2: '{skip.modifier2}',
        },
      },
    },
  },
};

function makeTask(optionValues: SelectedTask['optionValues']): SelectedTask {
  return {
    id: 'task-1',
    taskName: 'demo_task',
    enabled: true,
    expanded: true,
    optionValues,
  };
}

describe('pipelineOverride placeholder substitution', () => {
  it('preserves literal $ replacement patterns without corrupting values or dropping overrides', () => {
    for (const tricky of ['p@ss$&123', 'foo$$bar', "a$'b", 'a$`b', 'C:\\Users\\$1\\test"quote']) {
      const task = makeTask({
        TextInputOption: {
          type: 'input',
          values: { first: tricky, second: 'ok', count: '7', flag: 'true' },
        },
      });
      const overrides = JSON.parse(
        generateTaskPipelineOverride(task, testInterface, 'petit_windows', 'default'),
      ) as Array<{ DemoNode?: Record<string, unknown> }>;

      const node = overrides.find((item) => item.DemoNode)?.DemoNode;
      expect(node).toBeDefined();
      expect(node?.exact_first).toBe(tricky);
      expect(node?.embedded).toBe(`prefix:${tricky}:suffix:ok`);
      expect(node?.count).toBe(7);
      expect(node?.flag).toBe(true);
    }
  });

  it('does not re-expand placeholders contained inside an earlier input value', () => {
    const task = makeTask({
      TextInputOption: {
        type: 'input',
        values: { first: 'literal {second} token', second: 'EXPANDED', count: '-3', flag: 'no' },
      },
    });
    const overrides = JSON.parse(
      generateTaskPipelineOverride(task, testInterface, 'petit_windows', 'default'),
    ) as Array<{ DemoNode?: Record<string, unknown> }>;

    const node = overrides.find((item) => item.DemoNode)?.DemoNode;
    expect(node?.exact_first).toBe('literal {second} token');
    expect(node?.exact_second).toBe('EXPANDED');
    expect(node?.embedded).toBe('prefix:literal {second} token:suffix:EXPANDED');
    expect(node?.count).toBe(-3);
    expect(node?.flag).toBe(false);
  });

  it('resolves hotkey primary and modifier placeholders as integer keycodes', () => {
    const task = makeTask({
      HotkeyOption: {
        type: 'hotkey',
        values: { skip: 'Ctrl+F' },
      },
    });
    const overrides = JSON.parse(
      generateTaskPipelineOverride(task, testInterface, 'petit_windows', 'default'),
    ) as Array<{ HotkeyNode?: Record<string, unknown> }>;

    const node = overrides.find((item) => item.HotkeyNode)?.HotkeyNode;
    expect(node).toEqual({
      key: 70,
      primary: 70,
      mod1: 17,
      mod2: 0,
    });
  });
});
