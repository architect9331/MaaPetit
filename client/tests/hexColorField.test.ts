import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('../src/components/ui/HexColorTextInput.tsx', import.meta.url),
  'utf8',
);

/**
 * The field is controlled, so every commit travels out to the parent and comes back as a
 * new `value`. Both of these rules exist because that round trip used to rewrite the
 * field mid-keystroke; they are behavioural, so they are asserted on the source.
 */
describe('hex colour field', () => {
  it('does not expand the three-digit shorthand while the user is typing', () => {
    // `normalizeHex('#4F4')` yields '#44ff44', so committing on every keystroke rewrote the
    // field to '#44FF44' after the third character and blocked the rest of the input.
    expect(source).toContain('const commitIfComplete');
    expect(source).toContain('digits.length !== 6');
    // The onChange path must go through that guard, never straight to onCommit.
    const onChange = source.slice(source.indexOf('onChange={'), source.indexOf('onKeyDown={'));
    expect(onChange).toContain('commitIfComplete(nextRaw)');
    expect(onChange).not.toContain('onCommit(normalized)');
  });

  it('ignores the parent echo of its own commit so the caret stays put', () => {
    expect(source).toContain('lastSent');
    expect(source).toMatch(/if \(lastSent\.current === next\)/);
    // The external value is still applied when it comes from somewhere else (the picker).
    expect(source).toMatch(/setRaw\(next\)/);
  });

  it('still accepts the shorthand when the user is done typing', () => {
    // Enter and blur both normalise whatever is in the field, shorthand included.
    const enter = source.slice(source.indexOf('onKeyDown={'), source.indexOf('onBlur={'));
    const blur = source.slice(source.indexOf('onBlur={'));
    expect(enter).toContain('normalizeHex(raw)');
    expect(blur).toContain('normalizeHex(raw)');
  });

  it('caps the field at seven characters', () => {
    expect(source).toContain('maxLength={7}');
  });
});

describe('hex colour field layout', () => {
  const modal = readFileSync(
    new URL('../src/features/settings/basic/CustomAccentModal.tsx', import.meta.url),
    'utf8',
  );
  const picker = readFileSync(
    new URL('../src/components/ui/ColorPickerPopover.tsx', import.meta.url),
    'utf8',
  );

  it('lets the field shrink instead of pushing past the column edge', () => {
    // `flex-1` alone leaves min-width:auto, so the field refused to shrink and overflowed
    // its column, running into the neighbouring control.
    const inputs = [...modal.matchAll(/<HexColorTextInput[\s\S]*?className="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(inputs.length).toBeGreaterThan(0);
    for (const className of inputs) {
      expect(className).toContain('min-w-0');
      expect(className).toContain('flex-1');
    }
  });

  it('keeps the colour swatch on the same height as the field', () => {
    // A 56px swatch next to a 34px field stretched the row and left the swatch overhanging.
    expect(picker).toContain('size-8 shrink-0 rounded-md');
    expect(picker).not.toContain('w-14 h-14');
  });
});
