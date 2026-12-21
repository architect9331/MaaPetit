import { expect, it } from 'vitest';
import { defaultWebhookBody, validWebhookTemplate } from '@/notifications/webhook';
import { inspectChannel } from '@/notifications/channel';
import contract from './webhookContract.json';

it.each(contract.cases)('checks the shared Webhook contract / $name', row => {
  const config = {
    type: 'customWebhook' as const,
    url: row.url ?? 'https://example.invalid/private-detail',
    headers: row.headers ?? '',
    body: row.body ?? '{}',
  };
  const result = inspectChannel(config);
  if (row.issue) expect(result).toEqual({ issue: row.issue });
  else expect(result).toEqual({ summary: new URL(config.url).origin });
});

it('previews the same default body the host renders without reinterpreting message tokens', () => {
  const sample = contract.cases.find(row => row.name === 'default')!;
  expect(defaultWebhookBody()).toBe(sample.body);
  expect(JSON.parse(defaultWebhookBody(contract, 2))).toEqual(sample.expected);
});

it('checks the host nesting boundary before accepting a template', () => {
  const nested = (depth: number) => '['.repeat(depth) + '"{content}"' + ']'.repeat(depth);
  expect(validWebhookTemplate(nested(127))).toBe(true);
  expect(validWebhookTemplate(nested(128))).toBe(false);
});
