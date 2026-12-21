import { expect, it } from 'vitest';
import { estimateFishingProfit } from '../src/utils/fishingProfit';
import price from '../src-tauri/examples/island/price.json';

it('keeps the isolated Rust replay fixture aligned with default fishing valuation', () => {
  for (const count of [100, 101, 105, 109]) {
    const r = estimateFishingProfit({ fish: { [price.species]: count } });
    expect(r.rows[0].unitWeighted).toBe(price.unitWeighted);
    expect(r.soupMultiplier).toBe(price.soupMultiplier);
    const paired = count - count % 2;
    expect(r.soupStrategyWeighted).toBeCloseTo(
      count * price.unitWeighted + paired * price.unitWeighted * (price.soupMultiplier - 1),
    );
  }
});
