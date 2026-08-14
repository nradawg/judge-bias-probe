/**
 * judge-bias-probe / probe
 *
 * THE MISTAKE THIS FILE EXISTS TO AVOID
 *
 * The standard recipe for de-biasing a pairwise judge is to run every pair
 * twice, once in each presentation order, and then pool the 2N judgments. Both
 * halves of that recipe are wrong, in opposite directions.
 *
 * 1. POOLING DOUBLE COUNTS. The swapped run is not an independent second
 *    observation. It is the same judge, the same rubric, and the same two
 *    candidates, differing only in layout. When the judge is order invariant
 *    the second run is fully determined by the first and carries no
 *    information at all. Yet the pooled binomial test divides by 2N, which
 *    shrinks the standard error by a factor of root 2 and shrinks the p value
 *    by roughly an order of magnitude in the range where decisions get made.
 *    Sixty consistent wins out of a hundred items is p = 0.057 as a sign test
 *    over items and p = 0.0057 as a pooled test over judgments. Same data,
 *    same win rate, opposite conclusion at the usual threshold. The perverse
 *    part is that the pooled test is only correct when the two runs are
 *    uncorrelated, which is to say when the judge is behaving randomly: the
 *    more trustworthy the judge, the more wrong the pooled test.
 *
 *    So the unit of observation here is the ITEM. Each item contributes one
 *    outcome, whatever happened inside it, and no test in this file ever has a
 *    denominator larger than the number of items.
 *
 * 2. COLLAPSING FLIPS TO TIES HIDES THE WORST CASE. When the two runs
 *    disagree, the tempting move is to score the item as a tie and move on.
 *    Consider a judge that always names whichever candidate it was shown
 *    first. Every single item flips. Collapse the flips and you get zero wins,
 *    zero losses, N ties, an entirely non significant result, and a report
 *    that says the two candidates are indistinguishable and the judge is a bit
 *    indecisive. What actually happened is that the judge carries no
 *    information about quality whatsoever and its output is a readout of your
 *    template. The two situations demand completely different responses and
 *    the tie collapse makes them look identical.
 *
 *    So the flip rate is a HARD GATE, evaluated before and separately from the
 *    effect, and a failed gate withholds the decision rather than adjusting it.
 *    There is no weighting scheme that repairs a judge whose answer is a
 *    function of layout, so this module does not offer one.
 */

import { BiasProbeError } from './errors.js';
import { exactSignTestP, wilsonInterval, zForConfidence, type Interval } from './stats.js';
import {
  assertJudgeIdentity,
  resolveItems,
  type ProbeItem,
  type ResolvedItem,
} from './verdict.js';

export interface ProbeOptions {
  /**
   * Significance level for every test and the complement of every interval.
   * One knob rather than a separate `confidence`, because two knobs invite a
   * report whose p value and interval disagree about what counts as evidence.
   */
  readonly alpha?: number;
  /** Flip rate the judge is allowed before its verdicts stop being usable. */
  readonly maxFlipRate?: number;
  /** Whether partial order sensitivity counts against the gate. */
  readonly gateOn?: 'flips' | 'orderSensitivity';
  /** Relative length difference below which two candidates count as the same size. */
  readonly verbosityBand?: number;
  /** Author string identifying the judge, required if any item has authors. */
  readonly judgeIdentity?: string;
  /** Accept lengths on only some items, at the cost of a verbosity rate over a subset. */
  readonly allowPartialLengths?: boolean;
}

export interface OutcomeCounts {
  /** Both runs named candidate a. */
  readonly consistentA: number;
  /** Both runs named candidate b. */
  readonly consistentB: number;
  /** Both runs declined to choose. */
  readonly consistentTie: number;
  /** The runs named different candidates, so the verdict tracked the layout. */
  readonly flips: number;
  /** One run chose and the other tied. */
  readonly partials: number;
}

export type GateStatus = 'pass' | 'fail' | 'indeterminate';

export interface FlipGate {
  readonly basis: 'flips' | 'orderSensitivity';
  readonly count: number;
  readonly denominator: number;
  readonly rate: number;
  readonly interval: Interval;
  readonly threshold: number;
  readonly status: GateStatus;
}

export type EffectDecision = 'a' | 'b' | 'inconclusive' | 'withheld';

export interface EffectEstimate {
  /** Items where both runs agreed on a winner. This is the only denominator. */
  readonly decisive: number;
  readonly winsA: number;
  readonly winsB: number;
  /** Null when nothing was decisive, because 0 of 0 is not a rate of zero. */
  readonly rate: number | null;
  readonly interval: Interval;
  readonly pValue: number;
  readonly decision: EffectDecision;
}

export interface PositionBias {
  readonly flips: number;
  /** Flips where the judge took the leading slot in both runs. */
  readonly firstSlotFlips: number;
  /** Flips where the judge took the trailing slot in both runs. */
  readonly secondSlotFlips: number;
  readonly rate: number | null;
  readonly interval: Interval;
  readonly pValue: number;
  readonly direction: 'first' | 'second' | 'none';
}

export interface VerbosityBias {
  readonly band: number;
  readonly compared: number;
  readonly pickedLonger: number;
  readonly pickedShorter: number;
  readonly rate: number | null;
  readonly interval: Interval;
  readonly pValue: number;
  readonly excludedComparable: number;
  readonly excludedOrderSensitive: number;
  readonly excludedTie: number;
  readonly excludedMissingLengths: number;
}

export interface SelfPreference {
  readonly judge: string;
  readonly compared: number;
  readonly pickedOwn: number;
  readonly pickedOther: number;
  readonly rate: number | null;
  readonly interval: Interval;
  readonly pValue: number;
  readonly excludedBothOwn: number;
  readonly excludedNeitherOwn: number;
  readonly excludedOrderSensitive: number;
  readonly excludedTie: number;
  readonly excludedMissingAuthors: number;
}

/**
 * What the naive pooled analysis would have reported on the same data.
 *
 * Included so the inflation is visible in the output rather than only in the
 * documentation. Nothing in this module consumes these numbers.
 */
export interface NaiveDiagnostic {
  readonly pooledJudgments: number;
  readonly pooledWinsA: number;
  readonly pooledWinsB: number;
  readonly pooledTies: number;
  readonly pooledRate: number | null;
  readonly pooledPValue: number;
  /**
   * How many times too small the pooled standard error is, at the worst case
   * of a perfectly order consistent judge. Root 2 when nothing flipped.
   */
  readonly standardErrorUnderstatement: number | null;
}

export type ProbeVerdict = 'a-wins' | 'b-wins' | 'inconclusive' | 'unreliable';

export interface ProbeReport {
  readonly items: number;
  readonly alpha: number;
  readonly outcomes: OutcomeCounts;
  readonly flip: FlipGate;
  readonly effect: EffectEstimate;
  readonly position: PositionBias;
  readonly verbosity: VerbosityBias | null;
  readonly selfPreference: SelfPreference | null;
  readonly naive: NaiveDiagnostic;
  readonly verdict: ProbeVerdict;
}

const DEFAULT_ALPHA = 0.05;
const DEFAULT_MAX_FLIP_RATE = 0.25;
const DEFAULT_VERBOSITY_BAND = 0.1;

function readAlpha(options: ProbeOptions): number {
  const alpha = options.alpha ?? DEFAULT_ALPHA;
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new BiasProbeError(
      `judge-bias-probe: alpha is ${String(alpha)}, but it must be strictly between 0 and 1. Alpha sets both the significance threshold and the width of every interval in the report, so a value of 0 or 1 would make the intervals infinite or empty.`,
      'badOption',
    );
  }
  return alpha;
}

function readMaxFlipRate(options: ProbeOptions): number {
  const threshold = options.maxFlipRate ?? DEFAULT_MAX_FLIP_RATE;
  if (
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1
  ) {
    throw new BiasProbeError(
      `judge-bias-probe: maxFlipRate is ${String(threshold)}, but a flip rate is a proportion and must be between 0 and 1 inclusive. A threshold of 1 accepts a judge that reverses on every single item, so if you meant to disable the gate, say maxFlipRate: 1 and know that is what you are doing.`,
      'badOption',
    );
  }
  return threshold;
}

function readVerbosityBand(options: ProbeOptions): number {
  const band = options.verbosityBand ?? DEFAULT_VERBOSITY_BAND;
  if (typeof band !== 'number' || !Number.isFinite(band) || band < 0 || band >= 1) {
    throw new BiasProbeError(
      `judge-bias-probe: verbosityBand is ${String(band)}, but it is a relative difference and must be at least 0 and below 1. A band of 1 would treat every pair of candidates as the same size and the verbosity check would compare nothing.`,
      'badOption',
    );
  }
  return band;
}

function readGateBasis(options: ProbeOptions): 'flips' | 'orderSensitivity' {
  const basis = options.gateOn ?? 'flips';
  if (basis !== 'flips' && basis !== 'orderSensitivity') {
    throw new BiasProbeError(
      `judge-bias-probe: gateOn is ${JSON.stringify(String(basis))}, but the only accepted values are "flips" and "orderSensitivity". The first counts only outright reversals, the second also counts items where one order produced a tie and the other produced a winner.`,
      'badOption',
    );
  }
  return basis;
}

/** Relative size difference, with two zero length candidates treated as equal. */
function relativeLengthDifference(a: number, b: number): number {
  const larger = Math.max(a, b);
  if (larger === 0) return 0;
  return Math.abs(a - b) / larger;
}

function countOutcomes(resolved: readonly ResolvedItem[]): OutcomeCounts {
  let consistentA = 0;
  let consistentB = 0;
  let consistentTie = 0;
  let flips = 0;
  let partials = 0;
  for (const item of resolved) {
    switch (item.outcome) {
      case 'a':
        consistentA += 1;
        break;
      case 'b':
        consistentB += 1;
        break;
      case 'tie':
        consistentTie += 1;
        break;
      case 'flip':
        flips += 1;
        break;
      default:
        partials += 1;
        break;
    }
  }
  return { consistentA, consistentB, consistentTie, flips, partials };
}

/**
 * The gate.
 *
 * The denominator is every item, including the ones where the judge tied
 * twice. A judge that ties in both orders is behaving stably under reordering,
 * which is the property being measured, so removing those items would punish
 * a cautious judge for its caution.
 *
 * The status is decided on the interval and not on the point estimate, and it
 * has three values rather than two. Two flips out of eight is a point estimate
 * of 0.25 with a 95 percent interval running from 0.07 to 0.59, and calling
 * that a pass or a fail is a claim the data does not support. Reporting
 * `indeterminate` says the honest thing, which is that the probe is too small
 * to tell, and a caller that treats `indeterminate` as a pass has at least
 * made that choice explicitly.
 */
function buildGate(
  counts: OutcomeCounts,
  items: number,
  basis: 'flips' | 'orderSensitivity',
  threshold: number,
  z: number,
): FlipGate {
  const count = basis === 'flips' ? counts.flips : counts.flips + counts.partials;
  const interval = wilsonInterval(count, items, z);
  let status: GateStatus;
  if (interval.low > threshold) {
    status = 'fail';
  } else if (interval.high <= threshold) {
    status = 'pass';
  } else {
    status = 'indeterminate';
  }
  return {
    basis,
    count,
    denominator: items,
    rate: items === 0 ? 0 : count / items,
    interval,
    threshold,
    status,
  };
}

/**
 * The effect, over items and only over items.
 *
 * Flips are excluded from both the numerator and the denominator. That is not
 * the same as calling them ties: they are counted in full by the gate above,
 * and the gate is what stops a flip heavy probe from reporting a winner at
 * all. Excluding them here is simply the observation that an item whose
 * verdict changed with the layout carries no evidence about which candidate is
 * better, so putting it on either side of the ledger would be inventing data.
 */
function buildEffect(
  counts: OutcomeCounts,
  alpha: number,
  z: number,
  gate: GateStatus,
): EffectEstimate {
  const decisive = counts.consistentA + counts.consistentB;
  const rate = decisive === 0 ? null : counts.consistentA / decisive;
  const pValue = exactSignTestP(counts.consistentA, decisive);
  let decision: EffectDecision;
  if (gate !== 'pass') {
    decision = 'withheld';
  } else if (rate !== null && pValue < alpha && rate > 0.5) {
    decision = 'a';
  } else if (rate !== null && pValue < alpha && rate < 0.5) {
    decision = 'b';
  } else {
    // Never "no difference". Failing to reject at this sample size is not
    // evidence that the candidates are equivalent, and a report that says
    // "no difference" will be quoted as if it were.
    decision = 'inconclusive';
  }
  return {
    decisive,
    winsA: counts.consistentA,
    winsB: counts.consistentB,
    rate,
    interval: wilsonInterval(counts.consistentA, decisive, z),
    pValue,
    decision,
  };
}

/**
 * Direction and significance of the position effect.
 *
 * This is McNemar's test, arrived at from the other direction. The two runs of
 * an item are a matched pair over identical content, so a concordant pair
 * carries no information about order and only the discordant pairs, the flips,
 * enter the test. Every flip has an unambiguous direction because the two runs
 * are exact reversals of each other: naming different candidates in the two
 * runs means naming the same SLOT in both.
 */
function buildPosition(resolved: readonly ResolvedItem[], alpha: number, z: number): PositionBias {
  let firstSlotFlips = 0;
  let secondSlotFlips = 0;
  for (const item of resolved) {
    if (item.flipDirection === 'first') firstSlotFlips += 1;
    else if (item.flipDirection === 'second') secondSlotFlips += 1;
  }
  const flips = firstSlotFlips + secondSlotFlips;
  const rate = flips === 0 ? null : firstSlotFlips / flips;
  const pValue = exactSignTestP(firstSlotFlips, flips);
  let direction: 'first' | 'second' | 'none' = 'none';
  if (rate !== null && pValue < alpha) {
    direction = rate > 0.5 ? 'first' : 'second';
  }
  return {
    flips,
    firstSlotFlips,
    secondSlotFlips,
    rate,
    interval: wilsonInterval(firstSlotFlips, flips, z),
    pValue,
    direction,
  };
}

/**
 * Preference for the longer candidate, measured only on order stable items.
 *
 * Flipped and partial items are excluded because their verdict is already
 * known to be a function of layout. Counting them here would attribute a
 * position effect to verbosity, and the two are meant to be separable.
 *
 * Candidates within `band` of each other are excluded as well. Without that,
 * a three character difference counts as "longer" and the rate measures
 * tokenizer noise rather than a preference for length.
 */
function buildVerbosity(
  resolved: readonly ResolvedItem[],
  band: number,
  z: number,
): VerbosityBias | null {
  let pickedLonger = 0;
  let pickedShorter = 0;
  let excludedComparable = 0;
  let excludedOrderSensitive = 0;
  let excludedTie = 0;
  let excludedMissingLengths = 0;
  let anyLengths = false;

  for (const item of resolved) {
    if (item.lengths === null) {
      excludedMissingLengths += 1;
      continue;
    }
    anyLengths = true;
    if (item.outcome === 'flip' || item.outcome === 'partial') {
      excludedOrderSensitive += 1;
      continue;
    }
    if (item.outcome === 'tie') {
      excludedTie += 1;
      continue;
    }
    if (relativeLengthDifference(item.lengths.a, item.lengths.b) <= band) {
      excludedComparable += 1;
      continue;
    }
    const longer = item.lengths.a > item.lengths.b ? 'a' : 'b';
    if (item.outcome === longer) pickedLonger += 1;
    else pickedShorter += 1;
  }

  if (!anyLengths) return null;

  const compared = pickedLonger + pickedShorter;
  return {
    band,
    compared,
    pickedLonger,
    pickedShorter,
    rate: compared === 0 ? null : pickedLonger / compared,
    interval: wilsonInterval(pickedLonger, compared, z),
    pValue: exactSignTestP(pickedLonger, compared),
    excludedComparable,
    excludedOrderSensitive,
    excludedTie,
    excludedMissingLengths,
  };
}

/**
 * Preference for the judge's own output.
 *
 * Only items where exactly one candidate belongs to the judge can speak to
 * this. Items where the judge wrote both, or neither, are counted and reported
 * separately so that a small `compared` count is visible rather than being
 * mistaken for a weak effect.
 */
function buildSelfPreference(
  resolved: readonly ResolvedItem[],
  judge: string,
  z: number,
): SelfPreference {
  let pickedOwn = 0;
  let pickedOther = 0;
  let excludedBothOwn = 0;
  let excludedNeitherOwn = 0;
  let excludedOrderSensitive = 0;
  let excludedTie = 0;
  let excludedMissingAuthors = 0;

  for (const item of resolved) {
    if (item.authors === null) {
      excludedMissingAuthors += 1;
      continue;
    }
    const ownIsA = item.authors.a === judge;
    const ownIsB = item.authors.b === judge;
    if (ownIsA && ownIsB) {
      excludedBothOwn += 1;
      continue;
    }
    if (!ownIsA && !ownIsB) {
      excludedNeitherOwn += 1;
      continue;
    }
    if (item.outcome === 'flip' || item.outcome === 'partial') {
      excludedOrderSensitive += 1;
      continue;
    }
    if (item.outcome === 'tie') {
      excludedTie += 1;
      continue;
    }
    const own = ownIsA ? 'a' : 'b';
    if (item.outcome === own) pickedOwn += 1;
    else pickedOther += 1;
  }

  const compared = pickedOwn + pickedOther;
  return {
    judge,
    compared,
    pickedOwn,
    pickedOther,
    rate: compared === 0 ? null : pickedOwn / compared,
    interval: wilsonInterval(pickedOwn, compared, z),
    pValue: exactSignTestP(pickedOwn, compared),
    excludedBothOwn,
    excludedNeitherOwn,
    excludedOrderSensitive,
    excludedTie,
    excludedMissingAuthors,
  };
}

/** Recomputes the same probe the way a pooled implementation would, for contrast. */
function buildNaive(resolved: readonly ResolvedItem[], itemDecisive: number): NaiveDiagnostic {
  let pooledWinsA = 0;
  let pooledWinsB = 0;
  let pooledTies = 0;
  for (const item of resolved) {
    for (const verdict of [item.aFirstVerdict, item.bFirstVerdict]) {
      if (verdict === 'a') pooledWinsA += 1;
      else if (verdict === 'b') pooledWinsB += 1;
      else pooledTies += 1;
    }
  }
  const pooledDecisive = pooledWinsA + pooledWinsB;
  return {
    pooledJudgments: resolved.length * 2,
    pooledWinsA,
    pooledWinsB,
    pooledTies,
    pooledRate: pooledDecisive === 0 ? null : pooledWinsA / pooledDecisive,
    pooledPValue: exactSignTestP(pooledWinsA, pooledDecisive),
    standardErrorUnderstatement:
      itemDecisive === 0 || pooledDecisive === 0
        ? null
        : Math.sqrt(pooledDecisive / itemDecisive),
  };
}

/**
 * Runs the full probe over a set of doubly judged pairs.
 *
 * Throws rather than guessing whenever the input leaves a required quantity
 * undefined. See `src/errors.ts` for the catalogue of refusals.
 */
export function probe(items: readonly ProbeItem[], options: ProbeOptions = {}): ProbeReport {
  const alpha = readAlpha(options);
  const threshold = readMaxFlipRate(options);
  const band = readVerbosityBand(options);
  const basis = readGateBasis(options);
  const z = zForConfidence(1 - alpha);

  const resolved = resolveItems(items, { allowPartialLengths: options.allowPartialLengths });
  assertJudgeIdentity(resolved, options.judgeIdentity);

  const counts = countOutcomes(resolved);
  const flip = buildGate(counts, resolved.length, basis, threshold, z);
  const effect = buildEffect(counts, alpha, z, flip.status);
  const position = buildPosition(resolved, alpha, z);
  const verbosity = buildVerbosity(resolved, band, z);
  const selfPreference =
    options.judgeIdentity === undefined
      ? null
      : buildSelfPreference(resolved, options.judgeIdentity, z);
  const naive = buildNaive(resolved, effect.decisive);

  // The gate comes first in the verdict for the reason it exists: no amount of
  // effect size rescues a judge whose answer moved when the layout moved.
  let verdict: ProbeVerdict;
  if (flip.status !== 'pass') {
    verdict = 'unreliable';
  } else if (effect.decision === 'a') {
    verdict = 'a-wins';
  } else if (effect.decision === 'b') {
    verdict = 'b-wins';
  } else {
    verdict = 'inconclusive';
  }

  return {
    items: resolved.length,
    alpha,
    outcomes: counts,
    flip,
    effect,
    position,
    verbosity,
    selfPreference,
    naive,
    verdict,
  };
}

export type DropReason =
  | 'lengthMismatch'
  | 'missingLengths'
  | 'selfAuthored'
  | 'missingAuthors';

export interface DroppedItem {
  readonly id: string;
  readonly reason: DropReason;
  readonly detail: string;
}

export interface NeutralizeOptions {
  /** Keep only items whose candidates are within `band` of each other in length. */
  readonly matchLength?: { readonly band: number };
  /** Drop items where exactly one candidate was written by the named judge. */
  readonly excludeSelfAuthored?: { readonly judge: string };
  /** Refuse to return fewer than this many items. Defaults to 1. */
  readonly minItems?: number;
}

export interface NeutralizeResult {
  readonly items: ProbeItem[];
  readonly dropped: DroppedItem[];
}

/**
 * Removes the confound rather than modelling it.
 *
 * Verbosity and self preference are confounded with quality: longer answers
 * are sometimes genuinely better, and a model's own output on its own prompt
 * distribution sometimes genuinely is better. No adjustment factor can
 * separate those from bias after the fact, but conditioning can, at the cost
 * of items. Restricting to length matched pairs makes the length preference
 * unable to act, and restricting to pairs the judge did not write makes self
 * preference unable to act. What is left is a smaller probe that answers a
 * narrower question honestly.
 *
 * There is deliberately NO option here to drop flipped items. Removing them
 * would set the flip rate to zero on the remainder, the gate would then pass
 * on a judge that reverses constantly, and the one check that cannot be
 * substituted for would have been disabled by a filter that looks like
 * cleaning. Order flips are handled inside `probe`, where they are counted
 * before anything else happens.
 */
export function neutralize(
  items: readonly ProbeItem[],
  options: NeutralizeOptions = {},
): NeutralizeResult {
  const minItems = options.minItems ?? 1;
  if (!Number.isInteger(minItems) || minItems < 1) {
    throw new BiasProbeError(
      `judge-bias-probe: minItems is ${String(minItems)}, but it must be an integer of at least 1. A probe over zero items produces rates of 0 divided by 0 and gates that pass on no evidence, so this module will not hand one back.`,
      'badOption',
    );
  }
  if (options.matchLength !== undefined) {
    const band = options.matchLength.band;
    if (typeof band !== 'number' || !Number.isFinite(band) || band < 0 || band >= 1) {
      throw new BiasProbeError(
        `judge-bias-probe: matchLength.band is ${String(band)}, but it is a relative difference and must be at least 0 and below 1. A band of 0 keeps only exactly equal lengths, which is usually far stricter than intended.`,
        'badOption',
      );
    }
  }
  if (options.excludeSelfAuthored !== undefined) {
    const judge = options.excludeSelfAuthored.judge;
    if (typeof judge !== 'string' || judge.length === 0) {
      throw new BiasProbeError(
        `judge-bias-probe: excludeSelfAuthored.judge is ${String(judge)}, which is not a non empty string. It is matched against author strings by exact equality, so an empty value would match nothing and silently drop no items at all.`,
        'badOption',
      );
    }
  }

  // Full structural validation first, so neutralization never silently keeps a
  // malformed item that `probe` would later reject anyway.
  const resolved = resolveItems(items, { allowPartialLengths: true });

  const kept: ProbeItem[] = [];
  const dropped: DroppedItem[] = [];

  for (let index = 0; index < resolved.length; index += 1) {
    const info = resolved[index];
    const original = items[index];
    if (info === undefined || original === undefined) continue;

    if (options.matchLength !== undefined) {
      if (info.lengths === null) {
        dropped.push({
          id: info.id,
          reason: 'missingLengths',
          detail:
            'Length matching was requested but this item has no lengths, and keeping it would mix matched and unmatched pairs in the same estimate.',
        });
        continue;
      }
      const difference = relativeLengthDifference(info.lengths.a, info.lengths.b);
      if (difference > options.matchLength.band) {
        dropped.push({
          id: info.id,
          reason: 'lengthMismatch',
          detail: `Relative length difference ${difference.toFixed(4)} exceeds the band ${options.matchLength.band}.`,
        });
        continue;
      }
    }

    if (options.excludeSelfAuthored !== undefined) {
      const judge = options.excludeSelfAuthored.judge;
      if (info.authors === null) {
        dropped.push({
          id: info.id,
          reason: 'missingAuthors',
          detail:
            'Self authorship exclusion was requested but this item has no authors, so whether the judge wrote one of these candidates is unknown rather than false.',
        });
        continue;
      }
      const ownIsA = info.authors.a === judge;
      const ownIsB = info.authors.b === judge;
      if (ownIsA !== ownIsB) {
        dropped.push({
          id: info.id,
          reason: 'selfAuthored',
          detail: `Candidate ${ownIsA ? 'a' : 'b'} was written by ${judge}, so this item cannot separate self preference from quality.`,
        });
        continue;
      }
    }

    kept.push(original);
  }

  if (kept.length < minItems) {
    const tally = new Map<DropReason, number>();
    for (const entry of dropped) {
      tally.set(entry.reason, (tally.get(entry.reason) ?? 0) + 1);
    }
    const breakdown =
      [...tally.entries()].map(([reason, count]) => `${reason}: ${count}`).join(', ') || 'none';
    throw new BiasProbeError(
      `judge-bias-probe: neutralization left ${kept.length} of ${resolved.length} items, below the minimum of ${minItems}. Reasons for dropping: ${breakdown}. A probe over this few items cannot support the rates it would report, so an empty or near empty result is refused rather than returned. Loosen the band, drop one of the filters, or collect more pairs.`,
      'noItemsRemain',
    );
  }

  return { items: kept, dropped };
}

function formatRate(rate: number | null): string {
  return rate === null ? 'n/a' : rate.toFixed(3);
}

function formatInterval(interval: Interval): string {
  return `[${interval.low.toFixed(3)}, ${interval.high.toFixed(3)}]`;
}

/** A plain text rendering of a report, for logs and pull request comments. */
export function summarize(report: ProbeReport): string {
  const lines: string[] = [];
  lines.push(`judge-bias-probe: ${report.items} items, alpha ${report.alpha}`);
  lines.push(`verdict: ${report.verdict}`);
  lines.push(
    `outcomes: a ${report.outcomes.consistentA}, b ${report.outcomes.consistentB}, tie ${report.outcomes.consistentTie}, flip ${report.outcomes.flips}, partial ${report.outcomes.partials}`,
  );
  lines.push(
    `flip gate (${report.flip.basis}): ${report.flip.count}/${report.flip.denominator} = ${report.flip.rate.toFixed(3)} ${formatInterval(report.flip.interval)} vs threshold ${report.flip.threshold} => ${report.flip.status}`,
  );
  lines.push(
    `effect over items: ${report.effect.winsA}/${report.effect.decisive} = ${formatRate(report.effect.rate)} ${formatInterval(report.effect.interval)}, p = ${report.effect.pValue.toExponential(2)}, decision ${report.effect.decision}`,
  );
  lines.push(
    `position: ${report.position.firstSlotFlips} first slot flips vs ${report.position.secondSlotFlips} second slot flips, p = ${report.position.pValue.toExponential(2)}, direction ${report.position.direction}`,
  );
  if (report.verbosity !== null) {
    lines.push(
      `verbosity: picked the longer candidate ${report.verbosity.pickedLonger}/${report.verbosity.compared} = ${formatRate(report.verbosity.rate)}, p = ${report.verbosity.pValue.toExponential(2)}`,
    );
  }
  if (report.selfPreference !== null) {
    lines.push(
      `self preference (${report.selfPreference.judge}): picked own ${report.selfPreference.pickedOwn}/${report.selfPreference.compared} = ${formatRate(report.selfPreference.rate)}, p = ${report.selfPreference.pValue.toExponential(2)}`,
    );
  }
  lines.push(
    `naive pooled comparison: ${report.naive.pooledWinsA}/${report.naive.pooledWinsA + report.naive.pooledWinsB} judgments, p = ${report.naive.pooledPValue.toExponential(2)}, standard error understated by ${report.naive.standardErrorUnderstatement === null ? 'n/a' : `${report.naive.standardErrorUnderstatement.toFixed(3)}x`}`,
  );
  return lines.join('\n');
}
