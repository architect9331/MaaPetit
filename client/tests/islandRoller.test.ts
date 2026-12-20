import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NumberRoller } from '@/components/fishing/NumberRoller';

it('renders one continuous strip per digit and preserves separators and the accessible value', () => {
  const html = renderToStaticMarkup(createElement(NumberRoller, { value: '1,204.5%' }));
  expect(html).toContain('aria-label="1,204.5%"');
  expect(html.split('0123456789'.split('').join('\n'))).toHaveLength(6);
  expect(html.match(/<span/g)).toHaveLength(1 + 5 * 2 + 3);
  expect(html).toContain('translateY(-50%)');
  for (const separator of ',.%') expect(html).toContain('>' + separator + '</span>');
});
