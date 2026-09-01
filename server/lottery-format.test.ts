import { describe, expect, it } from 'vitest';
import { parseLotteryNumbers } from './lottery-format';

describe('parseLotteryNumbers', () => {
  it('parses JSON arrays and normalizes numeric values', () => {
    expect(parseLotteryNumbers('[1,"5",10,15,20,25]')).toEqual([1, 5, 10, 15, 20, 25]);
  });

  it('supports legacy comma-separated values', () => {
    expect(parseLotteryNumbers('1, 5, 10, 15, 20, 25')).toEqual([1, 5, 10, 15, 20, 25]);
  });

  it('returns an empty list for missing or invalid values', () => {
    expect(parseLotteryNumbers(undefined)).toEqual([]);
    expect(parseLotteryNumbers('not-numbers')).toEqual([]);
  });
});
