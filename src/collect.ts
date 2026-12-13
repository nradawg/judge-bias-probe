/**
 * judge-bias-probe / collect
 *
 * The part that actually calls the judge. Everything else in this module reads
 * verdicts somebody already recorded, and the recording is where the two
 * mistakes the README is about get made: the pair is shown in one order only,
 * or the verdict is mapped onto a candidate before it is stored.
 *
 * `collect` takes the pairs and one function that asks the judge about a
 * single presentation, shows every pair in both orders, and returns items in
 * the shape `probe` accepts. The judge function is handed `first` and `second`
 * and nothing else. It is never told which candidate is which, so it cannot
 * leak that into the prompt, and it answers with a slot, so the verdict stays
 * in presentation space by construction.
 *
 * A judge call that throws, or answers with something that is not a slot, is
 * not a tie and is not a flip. The item is left out of the result and named in
 * `failed`, for the same reason `neutralize` names what it dropped: a probe
 * that shrinks should say so.
 */

import { BiasProbeError } from './errors.js';
import type { Authors, Candidate, Lengths, ProbeItem, Run, Slot } from './verdict.js';

export interface CollectPair<T = string> {
  /** Identifies the item in the report. Must be unique across the pairs. */
  readonly id: string;
  readonly a: T;
  readonly b: T;
  /** Optional. Overrides the measured lengths for this pair. */
  readonly lengths?: Lengths;
  /** Optional, the model or person that produced each candidate. */
  readonly authors?: Authors;
}

/** One presentation of one pair. Deliberately silent about which candidate is which. */
export interface Presentation<T = string> {
  readonly id: string;
  readonly first: T;
  readonly second: T;
}

/**
 * Asks the judge about one presentation and answers with the slot it named.
 * Returning null means the reply could not be read, which is recorded as a
 * failure rather than guessed at. `parseSlot` returns exactly that.
 */
export type Judge<T = string> = (
  presentation: Presentation<T>,
) => Slot | null | Promise<Slot | null>;

export interface CollectOptions<T = string> {
  /** Judge calls in flight at once. Defaults to 4. */
  readonly concurrency?: number;
  /**
   * Length of one candidate, in any unit. Defaults to the string length when
   * both candidates are strings, and to no lengths at all otherwise.
   */
  readonly measure?: (candidate: T) => number;
}

export type FailureReason = 'judgeThrew' | 'badChoice';

export interface FailedRun {
  readonly id: string;
  /** Which candidate was in the first slot for the run that failed. */
  readonly first: Candidate;
  readonly reason: FailureReason;
  readonly message: string;
}

export interface CollectResult {
  /** Items with both runs recorded, in the order the pairs were given. */
  readonly items: ProbeItem[];
  /** Every run that produced no usable verdict. Its item is absent from `items`. */
  readonly failed: FailedRun[];
}

const DEFAULT_CONCURRENCY = 4;
const SLOTS: readonly string[] = ['first', 'second', 'tie'];
const ORDERS: readonly Candidate[] = ['a', 'b'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readConcurrency(options: CollectOptions<never>): number {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1) {
    throw new BiasProbeError(
      `judge-bias-probe: concurrency is ${String(concurrency)}, but it must be a whole number of at least 1. It is the number of judge calls in flight at once, and zero of them would never finish.`,
      'badOption',
    );
  }
  return concurrency;
}

function assertPairs(pairs: unknown): asserts pairs is readonly CollectPair<unknown>[] {
  if (!Array.isArray(pairs)) {
    throw new BiasProbeError(
      'judge-bias-probe: collect expects an array of pairs, each { id, a, b }. Something other than an array was passed.',
      'invalidInput',
    );
  }
  if (pairs.length === 0) {
    throw new BiasProbeError(
      'judge-bias-probe: collect was handed zero pairs. There is nothing to show the judge, and the probe built on the result would have every rate at 0 divided by 0.',
      'emptyProbe',
    );
  }
  const seen = new Set<string>();
  pairs.forEach((pair: unknown, index: number) => {
    if (!isRecord(pair) || typeof pair['id'] !== 'string' || pair['id'].length === 0) {
      throw new BiasProbeError(
        `judge-bias-probe: pairs[${index}] has no usable id. A pair is { id, a, b }, and the id is how the item is named in the report and in the failure log, so it has to be a non empty string.`,
        'invalidInput',
      );
    }
    const id = pair['id'];
    if (!('a' in pair) || !('b' in pair) || pair['a'] === undefined || pair['b'] === undefined) {
      throw new BiasProbeError(
        `judge-bias-probe: pair ${JSON.stringify(id)} is missing candidate a or candidate b. Both are shown to the judge, once in each order, so neither can be left out.`,
        'invalidInput',
      );
    }
    if (seen.has(id)) {
      throw new BiasProbeError(
        `judge-bias-probe: the id ${JSON.stringify(id)} appears on more than one pair. That would send one comparison to the judge twice and count it as two items, which tightens every interval in the report for free. Give each pair its own id.`,
        'duplicateId',
      );
    }
    seen.add(id);
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function measureLengths<T>(pair: CollectPair<T>, options: CollectOptions<T>): Lengths | null {
  if (pair.lengths !== undefined) return pair.lengths;
  if (options.measure !== undefined) {
    return { a: options.measure(pair.a), b: options.measure(pair.b) };
  }
  if (typeof pair.a === 'string' && typeof pair.b === 'string') {
    return { a: pair.a.length, b: pair.b.length };
  }
  return null;
}

/**
 * Shows every pair to the judge in both orders and returns the items `probe`
 * accepts. Resolves once every call has settled. Rejects only on input that
 * could not be probed at all, or when no pair came back with both runs.
 */
export async function collect<T = string>(
  pairs: readonly CollectPair<T>[],
  judge: Judge<T>,
  options: CollectOptions<T> = {},
): Promise<CollectResult> {
  assertPairs(pairs);
  if (typeof judge !== 'function') {
    throw new BiasProbeError(
      'judge-bias-probe: collect expects a judge function as its second argument. It is called with { id, first, second } and answers with "first", "second", or "tie".',
      'invalidInput',
    );
  }
  if (options.measure !== undefined && typeof options.measure !== 'function') {
    throw new BiasProbeError(
      'judge-bias-probe: measure must be a function from one candidate to its length. Leave it out to use string length.',
      'badOption',
    );
  }
  const concurrency = readConcurrency(options as CollectOptions<never>);

  const total = pairs.length * ORDERS.length;
  const choices: (Slot | undefined)[] = new Array<Slot | undefined>(total).fill(undefined);
  const failures: (FailedRun | undefined)[] = new Array<FailedRun | undefined>(total).fill(
    undefined,
  );

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < total) {
      const task = next;
      next += 1;
      const pair = pairs[Math.floor(task / ORDERS.length)] as CollectPair<T>;
      const first = ORDERS[task % ORDERS.length] as Candidate;
      const presentation: Presentation<T> =
        first === 'a'
          ? { id: pair.id, first: pair.a, second: pair.b }
          : { id: pair.id, first: pair.b, second: pair.a };
      try {
        const choice: unknown = await judge(presentation);
        if (typeof choice === 'string' && SLOTS.includes(choice)) {
          choices[task] = choice as Slot;
        } else {
          failures[task] = {
            id: pair.id,
            first,
            reason: 'badChoice',
            message: `the judge answered ${typeof choice === 'string' ? JSON.stringify(choice) : String(choice)}, which is not "first", "second", or "tie"`,
          };
        }
      } catch (error) {
        failures[task] = { id: pair.id, first, reason: 'judgeThrew', message: errorMessage(error) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));

  const items: ProbeItem[] = [];
  pairs.forEach((pair, index) => {
    const aFirst = choices[index * ORDERS.length];
    const bFirst = choices[index * ORDERS.length + 1];
    if (aFirst === undefined || bFirst === undefined) return;
    const runs: readonly [Run, Run] = [
      { first: 'a', choice: aFirst },
      { first: 'b', choice: bFirst },
    ];
    const lengths = measureLengths(pair, options);
    items.push({
      id: pair.id,
      runs,
      ...(lengths === null ? {} : { lengths }),
      ...(pair.authors === undefined ? {} : { authors: pair.authors }),
    });
  });

  const failed = failures.filter((failure): failure is FailedRun => failure !== undefined);
  if (items.length === 0) {
    const sample = failed[0];
    throw new BiasProbeError(
      `judge-bias-probe: all ${pairs.length} pairs lost at least one of their two runs, so there is no item with both orders recorded and nothing to probe. ${failed.length} of ${total} judge calls failed. The first was pair ${JSON.stringify(sample?.id)} with candidate ${sample?.first} first: ${sample?.message}.`,
      'noItemsRemain',
    );
  }
  return { items, failed };
}

export interface SlotLabels {
  /** What the judge was told to write when it prefers the first response. */
  readonly first: string;
  /** What the judge was told to write when it prefers the second response. */
  readonly second: string;
  /** What the judge was told to write when it declines to choose. Omit if ties are not offered. */
  readonly tie?: string;
}

const DEFAULT_LABELS: SlotLabels = { first: '[[A]]', second: '[[B]]', tie: '[[C]]' };

function containsLabel(text: string, label: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(label, from);
    if (at === -1) return false;
    const before = at === 0 ? '' : (text[at - 1] as string);
    const after = text[at + label.length] ?? '';
    // A label glued to a letter or digit is part of some other word.
    if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

/**
 * Reads a judge's reply into a slot. The labels name SLOTS, so the prompt must
 * call the first response shown by the `first` label whichever candidate it is.
 *
 * Matching is case sensitive and on whole tokens. It returns null when no label
 * is present, and also when more than one is: a reply that names both sides has
 * not been read by picking whichever came last.
 */
export function parseSlot(text: string, labels: SlotLabels = DEFAULT_LABELS): Slot | null {
  if (typeof text !== 'string') return null;
  const entries: [Slot, string | undefined][] = [
    ['first', labels.first],
    ['second', labels.second],
    ['tie', labels.tie],
  ];
  const present = new Set<string>();
  for (const [, label] of entries) {
    if (label === undefined) continue;
    if (typeof label !== 'string' || label.length === 0 || present.has(label)) {
      throw new BiasProbeError(
        'judge-bias-probe: parseSlot labels must be distinct non empty strings. Two slots sharing a label could not be told apart in the reply.',
        'badOption',
      );
    }
    present.add(label);
  }
  let found: Slot | null = null;
  for (const [slot, label] of entries) {
    if (label === undefined || !containsLabel(text, label)) continue;
    if (found !== null) return null;
    found = slot;
  }
  return found;
}
