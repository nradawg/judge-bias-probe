/**
 * judge-bias-probe / errors
 *
 * One error type with a machine readable code, so a caller can branch on the
 * kind of problem without matching on prose. Every message thrown by this
 * module says what went wrong, why that matters for the number being computed,
 * and what to change. A probe that guesses at ambiguous input produces a
 * confident bias estimate that nobody can audit, which is worse than a crash.
 */

export type BiasProbeErrorCode =
  /** The input was not the shape the module accepts. */
  | 'invalidInput'
  /** Two items share an id, which would double count one comparison. */
  | 'duplicateId'
  /** An item's two runs present the same candidate first, so nothing was swapped. */
  | 'notSwapped'
  /** A length was negative, not finite, or not a number. */
  | 'badLength'
  /** Some items carry lengths and some do not, so a verbosity rate would describe an unstated subset. */
  | 'partialLengths'
  /** Items carry authors but no judge identity was supplied. */
  | 'missingJudgeIdentity'
  /** The supplied judge identity never appears as an author, so the check would silently not run. */
  | 'unknownJudgeIdentity'
  /** An option was outside its accepted range. */
  | 'badOption'
  /** The probe was handed zero items. */
  | 'emptyProbe'
  /** Neutralization removed so much that the remainder cannot support a report. */
  | 'noItemsRemain'
  /** A count is large enough that the exact test would not finish in reasonable time. */
  | 'unsupportedSize';

export class BiasProbeError extends Error {
  constructor(
    message: string,
    readonly code: BiasProbeErrorCode,
  ) {
    super(message);
    this.name = 'BiasProbeError';
  }
}
