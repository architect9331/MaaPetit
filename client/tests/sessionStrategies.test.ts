import { expect, it } from 'vitest';
import { sessionStrategies } from '../src/utils/fishingStrategy';

it('keeps effective route, cast, target and model fallback for the recorded pond run', () => {
  const fields = sessionStrategies('inland_lake', {
    target_quality: 'gold_only', patrol_strategy: 'inner_bank',
    cast_strategy: 'predictive_flick', line_model: 'v4_fallback_v7',
  });
  expect(fields.map(x => x.key)).toEqual(['gold_only', 'inner_bank', 'predictive_flick', 'v4_fallback_v7']);
  expect(fields[3].model).toBe('v4 → v7');
});

it('never infers historical settings or exposes pond options at sea', () => {
  expect(sessionStrategies('coastal', { target_quality: 'constructor' }).map(x => x.key))
    .toEqual(['missing', 'missing']);
  expect(sessionStrategies('assist')).toEqual([]);
  expect(sessionStrategies('inland_lake').every(x => x.key === 'missing')).toBe(true);
});
