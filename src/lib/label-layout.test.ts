import { describe, expect, it } from 'vitest';
import { placeStarLabel } from './label-layout';

describe('star label layout', () => {
  it('keeps a free label in the conventional upper-right quadrant', () => {
    const placement = placeStarLabel({ x: 400, y: 300 }, 80, 20, 10, 1000, 800, []);
    expect(placement).toMatchObject({ x: 410, y: 291.4, anchor: 'start' });
    expect(placement?.box.x).toBeGreaterThan(400);
    expect(placement?.box.y).toBeLessThan(300);
  });

  it('moves a label to a collision-free side of the same star', () => {
    const first = placeStarLabel({ x: 400, y: 300 }, 80, 20, 10, 1000, 800, []);
    expect(first).not.toBeNull();
    const second = placeStarLabel({ x: 400, y: 300 }, 80, 20, 10, 1000, 800, [first!.box]);
    expect(second?.anchor).toBe('end');
    expect(second?.box.x).toBeLessThan(400);
  });

  it('does not place a label outside the sky frame', () => {
    const placement = placeStarLabel({ x: 990, y: 10 }, 90, 20, 10, 1000, 200, []);
    expect(placement?.anchor).toBe('end');
    expect(placement!.box.x).toBeGreaterThanOrEqual(0);
    expect(placement!.box.x + placement!.box.width).toBeLessThanOrEqual(1000);
  });
});
