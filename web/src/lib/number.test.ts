import { describe, expect, it } from 'vitest';
import { formatChange } from './number';

describe('formatChange', () => {
  it.each([
    [0.1234, 2, '+12.34%'],
    [-0.5, 2, '−50.00%'],
    [12.5, 0, '+1,250%'],
    [0, 2, '0.00%'],
    // Neither +0 nor −0.
    [0.00001, 2, '0.00%'],
    [-0.0004, 1, '0.0%'],
  ])('writes %s with %s decimals as %s', (ratio, digits, expected) => {
    expect(formatChange(ratio, digits)).toBe(expected);
  });
});
