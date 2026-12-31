import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ColorInput } from '@/components/ui/FormControls';

const swatch = (value: string, placeholder?: string) =>
  renderToStaticMarkup(createElement(ColorInput, { value, placeholder, onChange: () => {} }))
    .match(/data-color-swatch="([^"]*)"/)?.[1];

describe('UID cover colour input', () => {
  it('shows the colour it recognises next to the code', () => {
    expect(swatch('#336699')).toBe('#336699');
    expect(swatch(' fA0 ')).toBe('#ffaa00');
    // Left empty: the swatch shows the default the cover will use.
    expect(swatch('', '#808080')).toBe('#808080');
    // Not a colour code: an empty swatch (the field's own check explains the format).
    expect(swatch('red')).toBe('none');
    expect(swatch('#12345')).toBe('none');
  });
});
