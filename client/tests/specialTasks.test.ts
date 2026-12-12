import { describe, expect, it } from 'vitest';
import type { SelectedTask } from '@/types/interface';
import {
  getMxuSpecialTask,
  MXU_EXTERNAL_NOTIFY_TASK_NAME,
} from '@/types/specialTasks';
import { formatPipelineOverrideForLog } from '@/utils/logRedaction';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';

describe('external notification special task', () => {
  it('registers a non-visual custom action with title/body inputs', () => {
    const task = getMxuSpecialTask(MXU_EXTERNAL_NOTIFY_TASK_NAME);
    expect(task?.entry).toBe('MXU_EXTERNAL_NOTIFY');
    expect(task?.taskDef.pipeline_override?.MXU_EXTERNAL_NOTIFY).toMatchObject({
      action: 'Custom',
      custom_action: 'MXU_EXTERNAL_NOTIFY_ACTION',
    });

    const option = task?.optionDefs.__MXU_EXTERNAL_NOTIFY_OPTION__;
    expect(option?.type).toBe('input');
    if (option?.type === 'input') {
      expect(option.inputs.map((input) => input.name)).toEqual(['title', 'body']);
    }
  });

  it('passes the custom title and body into the custom action params', () => {
    const task: SelectedTask = {
      id: 'task-1',
      taskName: MXU_EXTERNAL_NOTIFY_TASK_NAME,
      enabled: true,
      optionValues: {
        __MXU_EXTERNAL_NOTIFY_OPTION__: {
          type: 'input',
          values: { title: 'Hello', body: 'World' },
        },
      },
      expanded: false,
    };

    const override = JSON.parse(generateTaskPipelineOverride(task, null));
    expect(override).toEqual([
      {
        MXU_EXTERNAL_NOTIFY: {
          action: 'Custom',
          custom_action: 'MXU_EXTERNAL_NOTIFY_ACTION',
          target: [0, 0, 1, 1],
          custom_action_param: { channel: 'all', title: 'Hello', body: 'World' },
        },
      },
    ]);
  });

  it.each(['qqBot', 'webhook', 'serverChanMax'])('limits delivery to the %s channel type', (channel) => {
    const task: SelectedTask = {
      id: 'task-1',
      taskName: MXU_EXTERNAL_NOTIFY_TASK_NAME,
      enabled: true,
      optionValues: {
        __MXU_EXTERNAL_NOTIFY_CHANNEL__: { type: 'select', caseName: channel },
        __MXU_EXTERNAL_NOTIFY_OPTION__: {
          type: 'input',
          values: { title: 'Hello', body: 'World' },
        },
      },
      expanded: false,
    };

    const override = JSON.parse(generateTaskPipelineOverride(task, null));
    expect(override.at(-1).MXU_EXTERNAL_NOTIFY.custom_action_param).toEqual({
      channel,
      title: 'Hello',
      body: 'World',
    });
  });

  it('keeps the custom title and body out of the start log', () => {
    const override = JSON.stringify([{ body: 'line 1\n"token"' }]);
    expect(formatPipelineOverrideForLog('MXU_EXTERNAL_NOTIFY', override)).toBe('***');
    expect(formatPipelineOverrideForLog('OTHER', '{"a":"secret"}', ['secret'])).toBe('{"a":"***"}');
  });
});
