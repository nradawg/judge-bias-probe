import { describe, expect, it } from 'vitest';
import {
  BiasProbeError,
  exactSignTestP,
  logFactorial,
  normalQuantile,
  wilsonInterval,
  zForConfidence,
} from '../src/index.js';

describe('logFactorial', () => {
  it('is exact for small arguments', () => {
    expect(logFactorial(0)).toBe(0);
    expect(logFactorial(1)).toBe(0);
    expect(logFactorial(5)).toBeCloseTo(Math.log(120), 12);
    expect(logFactorial(10)).toBeCloseTo(Math.log(3628800), 9);
  });

  it('joins the table and the asymptotic series without a visible step', () => {
    // The table stops at 1024. If the Stirling branch disagreed with it, a p
    // value whose tail happened to straddle the boundary would jump.
    const step = logFactorial(1025) - logFactorial(1024);
    expect(step).toBeCloseTo(Math.log(1025), 9);
  });

  it('refuses arguments that are not counts', () => {
    expect(() => logFactorial(-1)).toThrow(BiasProbeError);
    expect(() => logFactorial(2.5)).toThrow(/not a non negative integer/);
  });
});

describe('exactSignTestP', () => {
  it('returns 1 for an empty sample instead of NaN', () => {
    // Zero decisive items is a legitimate outcome and the honest p value for
    // no evidence is 1. NaN would silently poison every later comparison.
    expect(exactSignTestP(0, 0)).toBe(1);
  });

  it('returns 1 on an exactly even split', () => {
    expect(exactSignTestP(5, 10)).toBe(1);
    expect(exactSignTestP(50, 100)).toBe(1);
  });

  it('matches known exact binomial values', () => {
    expect(exactSignTestP(10, 10)).toBeCloseTo(0.001953125, 12);
    expect(exactSignTestP(9, 10)).toBeCloseTo(0.021484375, 12);
    expect(exactSignTestP(6, 6)).toBeCloseTo(0.03125, 12);
    expect(exactSignTestP(60, 100)).toBeCloseTo(0.0568879336, 9);
    expect(exactSignTestP(65, 100)).toBeCloseTo(0.0035176417, 9);
  });

  it('is symmetric under swapping successes and failures', () => {
    for (let k = 0; k <= 30; k += 1) {
      expect(exactSignTestP(k, 30)).toBeCloseTo(exactSignTestP(30 - k, 30), 14);
    }
  });

  it('stays inside the unit interval across a sweep', () => {
    for (let n = 0; n <= 40; n += 1) {
      for (let k = 0; k <= n; k += 1) {
        const p = exactSignTestP(k, n);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(1);
      }
    }
  });

  it('falls monotonically as the observation moves away from the centre', () => {
    let previous = Number.POSITIVE_INFINITY;
    for (let k = 25; k <= 50; k += 1) {
      const p = exactSignTestP(k, 50);
      expect(p).toBeLessThanOrEqual(previous + 1e-15);
      previous = p;
    }
  });

  it('stays finite and useful at a hundred thousand trials', () => {
    const p = exactSignTestP(50_500, 100_000);
    expect(Number.isFinite(p)).toBe(true);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeCloseTo(0.00158236, 7);
  });

  it('refuses fractional counts', () => {
    expect(() => exactSignTestP(1.5, 10)).toThrow(/must be integers/);
  });

  it('refuses more successes than trials', () => {
    expect(() => exactSignTestP(11, 10)).toThrow(/impossible/);
    expect(() => exactSignTestP(-1, 10)).toThrow(BiasProbeError);
  });

  it('refuses a sample too large to sum exactly', () => {
    expect(() => exactSignTestP(1, 30_000_000)).toThrow(/above the supported limit/);
  });
});

describe('wilsonInterval', () => {
  const z = zForConfidence(0.95);

  it('spans the whole unit interval when there is no data', () => {
    expect(wilsonInterval(0, 0, z)).toEqual({ low: 0, high: 1 });
  });

  it('does not collapse to a point at zero successes', () => {
    // The textbook normal interval is [0, 0] here, which would let a gate on
    // three items pass with total confidence.
    const interval = wilsonInterval(0, 3, z);
    expect(interval.low).toBe(0);
    expect(interval.high).toBeGreaterThan(0.4);
  });

  it('does not collapse to a point at full successes', () => {
    const interval = wilsonInterval(3, 3, z);
    expect(interval.high).toBe(1);
    expect(interval.low).toBeLessThan(0.7);
  });

  it('never leaves the unit interval', () => {
    for (let n = 1; n <= 30; n += 1) {
      for (let k = 0; k <= n; k += 1) {
        const interval = wilsonInterval(k, n, z);
        expect(interval.low).toBeGreaterThanOrEqual(0);
        expect(interval.high).toBeLessThanOrEqual(1);
        expect(interval.low).toBeLessThanOrEqual(interval.high);
      }
    }
  });

  it('tightens as the sample grows', () => {
    const small = wilsonInterval(5, 10, z);
    const large = wilsonInterval(500, 1000, z);
    expect(large.high - large.low).toBeLessThan(small.high - small.low);
  });
});

describe('normalQuantile', () => {
  it('reproduces the familiar critical values', () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 6);
    expect(normalQuantile(0.995)).toBeCloseTo(2.575829, 6);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 9);
  });

  it('is antisymmetric about one half', () => {
    for (const p of [0.001, 0.01, 0.1, 0.3, 0.45]) {
      expect(normalQuantile(p)).toBeCloseTo(-normalQuantile(1 - p), 7);
    }
  });

  it('refuses the endpoints where the quantile is infinite', () => {
    expect(() => normalQuantile(0)).toThrow(/strictly between 0 and 1/);
    expect(() => normalQuantile(1)).toThrow(BiasProbeError);
    expect(() => normalQuantile(Number.NaN)).toThrow(BiasProbeError);
  });
});

describe('zForConfidence', () => {
  it('matches the two sided multipliers in common use', () => {
    expect(zForConfidence(0.95)).toBeCloseTo(1.959964, 6);
    expect(zForConfidence(0.99)).toBeCloseTo(2.575829, 6);
    expect(zForConfidence(0.9)).toBeCloseTo(1.644854, 5);
  });
});
