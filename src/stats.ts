/**
 * judge-bias-probe / stats
 *
 * Exact small sample statistics, because a judge probe is usually run over
 * tens or low hundreds of items and that is precisely where a normal
 * approximation is worst. A z test on 20 items reports a p value that is off
 * by enough to move a decision, and the whole point of this module is that
 * the decision should not move for a reason that is an artifact of the
 * arithmetic.
 *
 * Everything here is a two sided test against p = 0.5. That is not a
 * simplification, it is the null every test in this module actually needs: a
 * sign test on paired judgments, and McNemar's test on discordant pairs, are
 * both "is this coin fair" once the pairing has been done correctly. The hard
 * part of this library is deciding what counts as one observation, not
 * inventing a test.
 */

import { BiasProbeError } from './errors.js';

export interface Interval {
  readonly low: number;
  readonly high: number;
}

/**
 * Above this many trials the exact tail sum is refused rather than run.
 * The loop is linear in the number of trials and this bound keeps the worst
 * case in the millisecond range. A probe with this many items has other
 * problems, and silently switching to an approximation at some hidden
 * threshold would mean two callers with similar data get p values computed by
 * different methods without being told.
 */
const MAX_TRIALS = 20_000_000;

/** Exact log factorials below this bound, an asymptotic series above it. */
const TABLE_LIMIT = 1024;

const LOG_FACTORIAL: readonly number[] = (() => {
  const table = new Array<number>(TABLE_LIMIT + 1);
  let accumulator = 0;
  table[0] = 0;
  for (let n = 1; n <= TABLE_LIMIT; n += 1) {
    accumulator += Math.log(n);
    table[n] = accumulator;
  }
  return table;
})();

const LOG_TWO_PI = Math.log(2 * Math.PI);

/**
 * Natural log of n factorial.
 *
 * Summing logs is exact enough for small n and is what the table holds. Above
 * the table the Stirling series is used, whose next omitted term at n = 1024
 * is around 5e-25, far below double precision, so the two branches agree to
 * the last bit that matters and no discontinuity is visible in a p value that
 * happens to straddle the boundary.
 */
export function logFactorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) {
    throw new BiasProbeError(
      `judge-bias-probe: logFactorial was called with ${String(n)}, which is not a non negative integer. Every count in this module is a number of items or a number of judgments, so a fractional or negative argument means a count was computed wrong upstream rather than that a generalised gamma function is wanted here.`,
      'invalidInput',
    );
  }
  if (n <= TABLE_LIMIT) {
    const cached = LOG_FACTORIAL[n];
    if (cached !== undefined) return cached;
  }
  const inverse = 1 / n;
  const square = inverse * inverse;
  return (
    n * Math.log(n) -
    n +
    0.5 * (LOG_TWO_PI + Math.log(n)) +
    inverse / 12 -
    (inverse * square) / 360 +
    (inverse * square * square) / 1260 -
    (inverse * square * square * square) / 1680
  );
}

/** Log of the binomial coefficient, used only through the tail sum below. */
function logChoose(n: number, k: number): number {
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * Two sided exact binomial test against p = 0.5.
 *
 * Returns 1 when there are no trials. That is deliberate and not a silent
 * failure: zero decisive comparisons is a legitimate outcome of a probe where
 * the judge tied everything, and the honest p value for no evidence is 1.
 * Returning NaN instead would poison every comparison downstream, and
 * returning 0 would announce a discovery from an empty sample.
 */
export function exactSignTestP(successes: number, trials: number): number {
  if (!Number.isInteger(successes) || !Number.isInteger(trials)) {
    throw new BiasProbeError(
      `judge-bias-probe: the sign test was called with successes=${String(successes)} and trials=${String(trials)}, and both must be integers because they are counts of items. A fractional count usually means two half credits were awarded somewhere, which this module deliberately does not do.`,
      'invalidInput',
    );
  }
  if (trials < 0 || successes < 0 || successes > trials) {
    throw new BiasProbeError(
      `judge-bias-probe: the sign test was called with ${successes} successes out of ${trials} trials, which is impossible. Successes must be between 0 and the number of trials inclusive. Check that the same set of items is feeding both counts.`,
      'invalidInput',
    );
  }
  if (trials > MAX_TRIALS) {
    throw new BiasProbeError(
      `judge-bias-probe: the exact test was asked for ${trials} trials, above the supported limit of ${MAX_TRIALS}. The exact tail is summed term by term, so this would take an unbounded amount of time. Aggregate or subsample the probe before testing it.`,
      'unsupportedSize',
    );
  }
  if (trials === 0) return 1;

  const tailEnd = Math.min(successes, trials - successes);
  // An exactly even split has the full distribution at least as extreme as the
  // observation, so the p value is 1 and the doubling below would overshoot.
  if (tailEnd * 2 === trials) return 1;

  const logHalfPower = trials * Math.LN2;
  let tail = 0;
  // Walk downward from the tail edge. Below the median the binomial terms
  // shrink monotonically as the index falls, so the first negligible term
  // guarantees every remaining term is negligible too and the loop can stop.
  // Walking upward instead would have to visit every index to know that.
  for (let k = tailEnd; k >= 0; k -= 1) {
    const term = Math.exp(logChoose(trials, k) - logHalfPower);
    tail += term;
    if (term < tail * 1e-17) break;
  }
  return Math.min(1, 2 * tail);
}

/**
 * Wilson score interval for a proportion.
 *
 * Chosen over the textbook normal interval because the rates this module
 * reports live near 0 and near 1: a well behaved judge has a flip rate close
 * to zero, and a maximally position biased one has a flip rate of exactly 1.
 * The normal interval at 0 successes is the single point zero, which would
 * make a gate on 3 items pass with total confidence. Wilson never collapses
 * and never leaves the unit interval.
 */
export function wilsonInterval(successes: number, trials: number, z: number): Interval {
  if (trials <= 0) return { low: 0, high: 1 };
  const zSquared = z * z;
  const denominator = trials + zSquared;
  const centre = (successes + zSquared / 2) / denominator;
  const spread =
    (z / denominator) *
    Math.sqrt((successes * (trials - successes)) / trials + zSquared / 4);
  return {
    low: Math.max(0, centre - spread),
    high: Math.min(1, centre + spread),
  };
}

/* Acklam's rational approximation to the inverse normal CDF. Relative error
 * stays below about 1.15e-9 over the whole open unit interval, which is far
 * finer than any confidence level a caller will pass and avoids pulling in a
 * dependency for one function. */
const LOW_BREAK = 0.02425;
const A0 = -3.969683028665376e1;
const A1 = 2.209460984245205e2;
const A2 = -2.759285104469687e2;
const A3 = 1.38357751867269e2;
const A4 = -3.066479806614716e1;
const A5 = 2.506628277459239;
const B0 = -5.447609879822406e1;
const B1 = 1.615858368580409e2;
const B2 = -1.556989798598866e2;
const B3 = 6.680131188771972e1;
const B4 = -1.328068155288572e1;
const C0 = -7.784894002430293e-3;
const C1 = -3.223964580411365e-1;
const C2 = -2.400758277161838;
const C3 = -2.549732539343734;
const C4 = 4.374664141464968;
const C5 = 2.938163982698783;
const D0 = 7.784695709041462e-3;
const D1 = 3.224671290700398e-1;
const D2 = 2.445134137142996;
const D3 = 3.754408661907416;

/** Inverse standard normal CDF, defined on the open interval between 0 and 1. */
export function normalQuantile(p: number): number {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    throw new BiasProbeError(
      `judge-bias-probe: normalQuantile was given ${String(p)}, but the inverse normal CDF is only defined strictly between 0 and 1. A probability of exactly 0 or 1 corresponds to an infinite quantile, which would turn a confidence interval into the whole real line.`,
      'invalidInput',
    );
  }
  if (p < LOW_BREAK) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      ((((C0 * q + C1) * q + C2) * q + C3) * q + C4) * q + C5
    ) / ((((D0 * q + D1) * q + D2) * q + D3) * q + 1);
  }
  if (p > 1 - LOW_BREAK) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(
      ((((C0 * q + C1) * q + C2) * q + C3) * q + C4) * q + C5
    ) / ((((D0 * q + D1) * q + D2) * q + D3) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((A0 * r + A1) * r + A2) * r + A3) * r + A4) * r + A5) * q) /
    (((((B0 * r + B1) * r + B2) * r + B3) * r + B4) * r + 1)
  );
}

/** Two sided z multiplier for a confidence level, for example 1.9600 at 0.95. */
export function zForConfidence(confidence: number): number {
  return normalQuantile((1 + confidence) / 2);
}
