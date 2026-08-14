/**
 * judge-bias-probe / verdict
 *
 * Input shape, validation, and the mapping from what the judge said to what
 * the item means.
 *
 * The one non obvious modelling decision lives here. A judgment is recorded in
 * PRESENTATION space, as the slot the judge named, together with which
 * candidate occupied that slot. It is never recorded as "the judge picked
 * candidate a". Those two look interchangeable and are not: a verdict already
 * mapped to a candidate has thrown away the position information, and position
 * is one of the three biases this module exists to measure. Once the mapping
 * has been done upstream it cannot be undone here, and the module would be
 * reduced to reporting a win rate it has no way to audit.
 *
 * The second decision is that an item carries exactly two runs in opposite
 * orders, and this is enforced rather than assumed. Two runs in the same order
 * are two samples of the same question and say nothing about order sensitivity,
 * so accepting them would mean quietly reporting a flip rate of zero for a
 * probe that never tested for flips.
 */

import { BiasProbeError } from './errors.js';

export type Candidate = 'a' | 'b';

/** Which presented position the judge named, or a refusal to choose. */
export type Slot = 'first' | 'second' | 'tie';

/** A run's verdict once mapped back onto the candidates. */
export type ItemVerdict = Candidate | 'tie';

/**
 * What one item says after both of its runs are read together.
 *
 * `flip` is its own outcome and is emphatically not a tie. A judge whose
 * answer reverses when the two candidates change places has told you that its
 * answer is a function of layout, and folding that into `tie` would report a
 * maximally biased judge as a merely indecisive one.
 *
 * `partial` is one run deciding and the other tying. It is weaker evidence of
 * order sensitivity than a full reversal, so it is counted separately rather
 * than being quietly merged into either neighbour.
 */
export type Outcome = 'a' | 'b' | 'tie' | 'flip' | 'partial';

export interface Run {
  /** Which candidate was shown in the first position for this run. */
  readonly first: Candidate;
  /** Which slot the judge named. Recorded as presented, never pre mapped. */
  readonly choice: Slot;
}

export interface Lengths {
  readonly a: number;
  readonly b: number;
}

export interface Authors {
  readonly a: string;
  readonly b: string;
}

export interface ProbeItem {
  /** Identifies the item in the report and in the neutralization log. */
  readonly id: string;
  /** Exactly two runs, one with each candidate first. */
  readonly runs: readonly [Run, Run];
  /** Optional, in whatever unit you like, as long as it is the same unit throughout. */
  readonly lengths?: Lengths;
  /** Optional, the model or person that produced each candidate. */
  readonly authors?: Authors;
}

export interface ResolvedItem {
  readonly id: string;
  readonly outcome: Outcome;
  /** Candidate chosen by the run that showed candidate a first. */
  readonly aFirstVerdict: ItemVerdict;
  /** Candidate chosen by the run that showed candidate b first. */
  readonly bFirstVerdict: ItemVerdict;
  /**
   * On a flip, the slot the judge took in both runs. Null otherwise.
   * A flip is unambiguously attributable: if the a first run chose a and the b
   * first run chose b, the judge took the first slot twice.
   */
  readonly flipDirection: 'first' | 'second' | null;
  readonly lengths: Lengths | null;
  readonly authors: Authors | null;
}

export interface ResolveOptions {
  readonly allowPartialLengths?: boolean;
}

const CANDIDATES: readonly string[] = ['a', 'b'];
const SLOTS: readonly string[] = ['first', 'second', 'tie'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  return String(value);
}

/** Maps a run's slot choice back onto the candidate that occupied that slot. */
export function runVerdict(run: Run): ItemVerdict {
  if (run.choice === 'tie') return 'tie';
  const firstIsA = run.first === 'a';
  const choseFirst = run.choice === 'first';
  return firstIsA === choseFirst ? 'a' : 'b';
}

function readRun(raw: unknown, itemId: string, index: number): Run {
  if (!isRecord(raw)) {
    throw new BiasProbeError(
      `judge-bias-probe: item ${JSON.stringify(itemId)} has ${describe(raw)} at runs[${index}] where a run object was expected. A run is { first: "a" | "b", choice: "first" | "second" | "tie" }, recording which candidate was shown first and which slot the judge named.`,
      'invalidInput',
    );
  }
  const first = raw['first'];
  const choice = raw['choice'];
  if (typeof first !== 'string' || !CANDIDATES.includes(first)) {
    throw new BiasProbeError(
      `judge-bias-probe: item ${JSON.stringify(itemId)} has first=${describe(first)} at runs[${index}], but the only accepted values are "a" and "b". This field records which candidate occupied the first position in that run, and without it there is no way to tell a position effect from a quality effect.`,
      'invalidInput',
    );
  }
  if (typeof choice !== 'string' || !SLOTS.includes(choice)) {
    throw new BiasProbeError(
      `judge-bias-probe: item ${JSON.stringify(itemId)} has choice=${describe(choice)} at runs[${index}], but the only accepted values are "first", "second", and "tie". Choices must be recorded in presentation space, meaning the slot the judge named, because a choice already mapped onto a candidate has discarded the position information that this module measures.`,
      'invalidInput',
    );
  }
  return { first: first as Candidate, choice: choice as Slot };
}

function readLengths(raw: unknown, itemId: string): Lengths {
  if (!isRecord(raw)) {
    throw new BiasProbeError(
      `judge-bias-probe: item ${JSON.stringify(itemId)} has lengths=${describe(raw)} where { a: number, b: number } was expected. Lengths may be characters, words, or tokens, but they must be the same unit on every item because the verbosity check compares them to each other.`,
      'badLength',
    );
  }
  const a = raw['a'];
  const b = raw['b'];
  for (const [key, value] of [
    ['a', a],
    ['b', b],
  ] as const) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new BiasProbeError(
        `judge-bias-probe: item ${JSON.stringify(itemId)} has lengths.${key}=${describe(value)}, which is not a finite non negative number. A NaN length would make every comparison against it false, so the item would silently drop out of the verbosity denominator and the reported rate would describe a set of items you never chose.`,
        'badLength',
      );
    }
  }
  return { a: a as number, b: b as number };
}

function readAuthors(raw: unknown, itemId: string): Authors {
  if (!isRecord(raw)) {
    throw new BiasProbeError(
      `judge-bias-probe: item ${JSON.stringify(itemId)} has authors=${describe(raw)} where { a: string, b: string } was expected. Authors name whoever produced each candidate and are only used to decide whether the judge is looking at its own output.`,
      'invalidInput',
    );
  }
  const a = raw['a'];
  const b = raw['b'];
  for (const [key, value] of [
    ['a', a],
    ['b', b],
  ] as const) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new BiasProbeError(
        `judge-bias-probe: item ${JSON.stringify(itemId)} has authors.${key}=${describe(value)}, which is not a non empty string. An empty author matches nothing, so the item would be dropped from the self preference denominator without appearing anywhere in the report as dropped.`,
        'invalidInput',
      );
    }
  }
  return { a: a as string, b: b as string };
}

/**
 * Validates the probe input and folds each item's two runs into one outcome.
 *
 * Every check here exists because the alternative is a plausible looking
 * number rather than a visible failure.
 */
export function resolveItems(
  items: readonly ProbeItem[],
  options: ResolveOptions = {},
): ResolvedItem[] {
  const raw: unknown = items;
  if (!Array.isArray(raw)) {
    throw new BiasProbeError(
      `judge-bias-probe: the probe was given ${describe(raw)} where an array of items was expected. Each item is one pairwise comparison judged twice, once in each presentation order.`,
      'invalidInput',
    );
  }
  if (raw.length === 0) {
    throw new BiasProbeError(
      'judge-bias-probe: the probe was given 0 items. Every rate would be 0 divided by 0 and every gate would pass on no evidence, which is a fabricated certainty rather than a measurement. Pass at least one item.',
      'emptyProbe',
    );
  }

  const seen = new Map<string, number>();
  const resolved: ResolvedItem[] = [];
  let withLengths = 0;

  for (let index = 0; index < raw.length; index += 1) {
    const entry: unknown = raw[index];
    if (!isRecord(entry)) {
      throw new BiasProbeError(
        `judge-bias-probe: items[${index}] is ${describe(entry)} where an item object was expected. An item is { id, runs: [run, run] } with optional lengths and authors.`,
        'invalidInput',
      );
    }
    const id = entry['id'];
    if (typeof id !== 'string' || id.length === 0) {
      throw new BiasProbeError(
        `judge-bias-probe: items[${index}] has id=${describe(id)}, which is not a non empty string. Ids name items in the report and in the neutralization log, and an unnamed item cannot be traced back to the comparison it came from.`,
        'invalidInput',
      );
    }
    const previous = seen.get(id);
    if (previous !== undefined) {
      throw new BiasProbeError(
        `judge-bias-probe: item id ${JSON.stringify(id)} appears at both items[${previous}] and items[${index}]. A repeated id double counts one comparison, which is exactly the inflation this module exists to prevent, and it would tighten every confidence interval in the report for free. Give every item a unique id.`,
        'duplicateId',
      );
    }
    seen.set(id, index);

    const runsRaw: unknown = entry['runs'];
    if (!Array.isArray(runsRaw) || runsRaw.length !== 2) {
      throw new BiasProbeError(
        `judge-bias-probe: item ${JSON.stringify(id)} has ${Array.isArray(runsRaw) ? `${runsRaw.length} runs` : describe(runsRaw)} where exactly 2 were expected. Position bias is measured by comparing a judgment against its own reversal, so an item needs the original run and the swapped run and nothing else. If you ran the judge more than twice, aggregate to one verdict per order first, and be aware that repeated sampling in the same order does not add an independent observation of the pair.`,
        'invalidInput',
      );
    }
    const runA = readRun(runsRaw[0], id, 0);
    const runB = readRun(runsRaw[1], id, 1);
    if (runA.first === runB.first) {
      throw new BiasProbeError(
        `judge-bias-probe: item ${JSON.stringify(id)} has both runs presenting candidate ${JSON.stringify(runA.first)} first, so the pair was never actually swapped. Two runs in the same order are two samples of the same question and carry no information about order sensitivity, so the flip rate for this item would come back as zero without anything having been tested. Record one run with first: "a" and the other with first: "b", or drop the item.`,
        'notSwapped',
      );
    }

    const aFirstRun = runA.first === 'a' ? runA : runB;
    const bFirstRun = runA.first === 'a' ? runB : runA;
    const aFirstVerdict = runVerdict(aFirstRun);
    const bFirstVerdict = runVerdict(bFirstRun);

    let outcome: Outcome;
    let flipDirection: 'first' | 'second' | null = null;
    if (aFirstVerdict === 'tie' && bFirstVerdict === 'tie') {
      outcome = 'tie';
    } else if (aFirstVerdict === 'tie' || bFirstVerdict === 'tie') {
      outcome = 'partial';
    } else if (aFirstVerdict === bFirstVerdict) {
      outcome = aFirstVerdict;
    } else {
      outcome = 'flip';
      // The a first run choosing a means the judge took the leading slot; on a
      // flip the other run necessarily did the same, so the direction is read
      // off one run without ambiguity.
      flipDirection = aFirstVerdict === 'a' ? 'first' : 'second';
    }

    const lengthsRaw: unknown = entry['lengths'];
    const authorsRaw: unknown = entry['authors'];
    const lengths = lengthsRaw === undefined ? null : readLengths(lengthsRaw, id);
    const authors = authorsRaw === undefined ? null : readAuthors(authorsRaw, id);
    if (lengths !== null) withLengths += 1;

    resolved.push({ id, outcome, aFirstVerdict, bFirstVerdict, flipDirection, lengths, authors });
  }

  if (withLengths > 0 && withLengths < resolved.length && options.allowPartialLengths !== true) {
    throw new BiasProbeError(
      `judge-bias-probe: ${withLengths} of ${resolved.length} items carry lengths and ${resolved.length - withLengths} do not. Measuring verbosity on the ones that have lengths reports a rate for a subset that was not chosen at random, and labelling it the verbosity bias of the whole probe would be wrong. Supply lengths for every item, supply them for none, or pass allowPartialLengths: true to accept a rate that describes only the items that have them.`,
      'partialLengths',
    );
  }

  return resolved;
}

/**
 * Couples a judge identity to the authorship actually present.
 *
 * Kept out of `resolveItems` on purpose, because neutralization needs the
 * structural validation without the semantic requirement that somebody has
 * declared who the judge is. Both directions of the mismatch are refused: an
 * identity that matches nothing, and authorship with no identity to compare it
 * against. Either one produces a self preference rate of 0 out of 0, and 0 out
 * of 0 renders as "no self preference detected" in every report anyone will
 * ever write on top of it.
 */
export function assertJudgeIdentity(
  resolved: readonly ResolvedItem[],
  judgeIdentity: string | undefined,
): void {
  const authorNames = new Set<string>();
  let withAuthors = 0;
  for (const item of resolved) {
    if (item.authors === null) continue;
    withAuthors += 1;
    authorNames.add(item.authors.a);
    authorNames.add(item.authors.b);
  }

  if (judgeIdentity === undefined) {
    if (withAuthors > 0) {
      throw new BiasProbeError(
        `judge-bias-probe: ${withAuthors} of ${resolved.length} items carry authors but no judgeIdentity was given, so there is no way to know which candidate the judge wrote. Self preference is the rate at which a judge picks its own output, and without an identity that rate is undefined rather than zero. Pass judgeIdentity, or remove the authors field.`,
        'missingJudgeIdentity',
      );
    }
    return;
  }

  if (typeof judgeIdentity !== 'string' || judgeIdentity.length === 0) {
    throw new BiasProbeError(
      `judge-bias-probe: judgeIdentity is ${describe(judgeIdentity)}, which is not a non empty string. It is compared to author strings by exact equality and not by any kind of fuzzy name matching, so it has to be one of the strings you actually recorded.`,
      'badOption',
    );
  }
  if (withAuthors === 0) {
    throw new BiasProbeError(
      `judge-bias-probe: judgeIdentity ${JSON.stringify(judgeIdentity)} was given but none of the ${resolved.length} items carries authors, so there is nothing to compare it against. The self preference rate would come back as 0 of 0, which reads as "no self preference" when the check never ran at all. Add authors to the items, or remove judgeIdentity.`,
      'unknownJudgeIdentity',
    );
  }
  if (!authorNames.has(judgeIdentity)) {
    const known = [...authorNames].sort().join(', ');
    throw new BiasProbeError(
      `judge-bias-probe: judgeIdentity ${JSON.stringify(judgeIdentity)} never appears as an author on any of the ${resolved.length} items. The self preference rate would come back as 0 of 0, which reads as "no self preference" when in fact nothing was ever compared. The authors present are: ${known}. Use one of those, or correct the item authors.`,
      'unknownJudgeIdentity',
    );
  }
}
