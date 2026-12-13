/**
 * judge-bias-probe
 *
 * Measure and neutralize position, verbosity, and self preference bias in
 * pairwise judges.
 *
 * Run every pair twice, once in each presentation order, and hand the pairs
 * here. The two things this module does differently from the usual recipe:
 *
 *   THE SWAPPED RUN IS NOT A SECOND OBSERVATION. It is the same judge on the
 *   same content with the layout changed, so pooling the 2N judgments and
 *   testing them as independent trials shrinks the standard error by root 2
 *   and turns a null result into a significant one. Every denominator in this
 *   module is a count of items, never a count of judgments.
 *
 *   AN ORDER FLIP IS NOT A TIE. A judge that always names whichever candidate
 *   it saw first flips on every item, and scoring those as ties reports it as
 *   a merely indecisive judge rather than one whose output is a readout of
 *   your template. The flip rate is a separate hard gate, and a failed gate
 *   withholds the decision instead of adjusting it.
 *
 * See README.md for the worked numbers.
 */

export { BiasProbeError, type BiasProbeErrorCode } from './errors.js';

export {
  exactSignTestP,
  logFactorial,
  normalQuantile,
  wilsonInterval,
  zForConfidence,
  type Interval,
} from './stats.js';

export {
  assertJudgeIdentity,
  resolveItems,
  runVerdict,
  type Authors,
  type Candidate,
  type ItemVerdict,
  type Lengths,
  type Outcome,
  type ProbeItem,
  type ResolvedItem,
  type ResolveOptions,
  type Run,
  type Slot,
} from './verdict.js';

export {
  collect,
  parseSlot,
  type CollectOptions,
  type CollectPair,
  type CollectResult,
  type FailedRun,
  type FailureReason,
  type Judge,
  type Presentation,
  type SlotLabels,
} from './collect.js';

export {
  neutralize,
  probe,
  summarize,
  type DropReason,
  type DroppedItem,
  type EffectDecision,
  type EffectEstimate,
  type FlipGate,
  type GateStatus,
  type NaiveDiagnostic,
  type NeutralizeOptions,
  type NeutralizeResult,
  type OutcomeCounts,
  type PositionBias,
  type ProbeOptions,
  type ProbeReport,
  type ProbeVerdict,
  type SelfPreference,
  type VerbosityBias,
} from './probe.js';
