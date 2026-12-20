import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TriStateCheckbox } from '@/components/ui/TriStateCheckbox';
import { TextInput } from '@/components/FormControls';

describe('workflow accessibility', () => {
  it.each([['off', 'false'], ['on', 'true'], ['once', 'mixed']] as const)(
    'names the %s checkbox and exposes its state',
    (state, checked) => {
      const html = renderToStaticMarkup(React.createElement(TriStateCheckbox, {
        state, title: 'Mail', onClick: () => {}, onToggleOnce: () => {},
      }));
      expect(html).toContain('aria-label="Mail"');
      expect(html).toContain(`aria-checked="${checked}"`);
      expect(html).toContain('aria-keyshortcuts="Shift+Space"');
    },
  );

  it('links an invalid field to both field and group feedback', () => {
    const html = renderToStaticMarkup(React.createElement(TextInput, {
      value: 'x', onChange: () => {}, ariaLabel: 'Timeout', hasError: true,
      describedBy: 'pattern minimum',
    }));
    expect(html).toContain('aria-label="Timeout"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="pattern minimum"');
  });
});
