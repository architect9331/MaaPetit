import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Instance, OptionDefinition } from '@/types/interface';
import { sanitizeCredentialBackup } from '@/stores/configFile';
import { buildTabConfigExportText, importTabConfigFromText } from '@/features/tasks/tabExportImport';
import fixture from './credentialBoundaries.json';

describe('credential boundaries shared with the host and MCP', () => {
  it.each(fixture.forms)('shares only public inputs for $name', async ({ value }) => {
    const instance = {
      name: 'sample',
      selectedTasks: [{ id: 't', taskName: 'sample', enabled: true, optionValues: { form: value } }],
    } as unknown as Instance;
    const options = { form: fixture.definition as OptionDefinition };
    const text = await buildTabConfigExportText(instance, 'project', '', '', options);
    // Inspect the wire before the importer drops any legacy fields.
    const encoded = text.trim().split('/').at(-1)!;
    const wire = JSON.parse(inflateRawSync(Buffer.from(encoded, 'base64url')).toString());
    expect(wire.t[0].ov.form).toEqual({ t: 'in', v: { label: 'visible' } });
    const { payload } = await importTabConfigFromText('project', text);
    expect(payload.selectedTasks[0].optionValues.form).toEqual({
      type: 'input', values: { label: 'visible' },
    });
  });

  it('keeps local envelopes while dropping proxy authentication and suffixes', () => {
    const input = { settings: { ...fixture.settings, proxy: fixture.proxy } };
    const backup = JSON.parse(sanitizeCredentialBackup(JSON.stringify(input))!);
    expect(backup.settings.proxy).not.toHaveProperty('url');
    expect(backup.settings.mirrorChyan).toEqual({});
    expect(backup.settings.externalNotification).toEqual(fixture.settings.externalNotification);
  });
});
