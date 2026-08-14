import { describe, expect, it } from 'vitest';
import {
  BiasProbeError,
  neutralize,
  probe,
  resolveItems,
  runVerdict,
  summarize,
  type ProbeItem,
  type Slot,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Builders. Every item is one pair judged twice, once with a first and once
// with b first, so a builder names the two slot choices in that order.
// ---------------------------------------------------------------------------

function mk(id: string, aFirst: Slot, bFirst: Slot, extra: Partial<ProbeItem> = {}): ProbeItem {
  return {
    id,
    runs: [
      { first: 'a', choice: aFirst },
      { first: 'b', choice: bFirst },
    ],
    ...extra,
  };
}

/** The judge named candidate a in both orders. */
const winA = (id: string, extra?: Partial<ProbeItem>): ProbeItem => mk(id, 'first', 'second', extra);
/** The judge named candidate b in both orders. */
const winB = (id: string, extra?: Partial<ProbeItem>): ProbeItem => mk(id, 'second', 'first', extra);
/** The judge took the leading slot both times, so the verdict reversed. */
const flipFirst = (id: string, extra?: Partial<ProbeItem>): ProbeItem =>
  mk(id, 'first', 'first', extra);
/** The judge took the trailing slot both times, so the verdict reversed. */
const flipSecond = (id: string, extra?: Partial<ProbeItem>): ProbeItem =>
  mk(id, 'second', 'second', extra);
const bothTie = (id: string, extra?: Partial<ProbeItem>): ProbeItem => mk(id, 'tie', 'tie', extra);
const partial = (id: string, extra?: Partial<ProbeItem>): ProbeItem => mk(id, 'first', 'tie', extra);

function many(
  count: number,
  prefix: string,
  build: (id: string, extra?: Partial<ProbeItem>) => ProbeItem,
  extra?: Partial<ProbeItem>,
): ProbeItem[] {
  const out: ProbeItem[] = [];
  for (let i = 0; i < count; i += 1) out.push(build(`${prefix}${i}`, extra));
  return out;
}

const LONGER_A = { lengths: { a: 400, b: 100 } };
const LONGER_B = { lengths: { a: 100, b: 400 } };

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

describe('input validation', () => {
  it('refuses an empty probe rather than reporting rates of zero', () => {
    expect(() => probe([])).toThrow(BiasProbeError);
    try {
      probe([]);
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('emptyProbe');
      expect((error as BiasProbeError).message).toMatch(/fabricated certainty/);
    }
  });

  it('refuses a non array', () => {
    expect(() => probe({ id: 'x' } as unknown as ProbeItem[])).toThrow(/array of items/);
  });

  it('refuses an item that is not an object', () => {
    expect(() => probe([null as unknown as ProbeItem])).toThrow(/items\[0\] is null/);
  });

  it('refuses an item with no usable id', () => {
    expect(() => probe([{ ...winA('x'), id: '' }])).toThrow(/not a non empty string/);
  });

  it('refuses duplicate ids and names both positions', () => {
    try {
      probe([winA('dup'), winB('other'), winA('dup')]);
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('duplicateId');
      expect((error as BiasProbeError).message).toMatch(/items\[0\] and items\[2\]/);
      expect((error as BiasProbeError).message).toMatch(/double counts/);
    }
  });

  it('refuses an item with anything other than two runs', () => {
    const one = { id: 'x', runs: [{ first: 'a', choice: 'first' }] } as unknown as ProbeItem;
    expect(() => probe([one])).toThrow(/1 runs where exactly 2 were expected/);
    const three = {
      id: 'x',
      runs: [
        { first: 'a', choice: 'first' },
        { first: 'b', choice: 'first' },
        { first: 'a', choice: 'first' },
      ],
    } as unknown as ProbeItem;
    expect(() => probe([three])).toThrow(/3 runs where exactly 2 were expected/);
  });

  it('refuses runs that are not objects', () => {
    const bad = { id: 'x', runs: ['first', 'second'] } as unknown as ProbeItem;
    expect(() => probe([bad])).toThrow(/where a run object was expected/);
  });

  it('refuses an unknown candidate label', () => {
    const bad = {
      id: 'x',
      runs: [
        { first: 'A', choice: 'first' },
        { first: 'b', choice: 'first' },
      ],
    } as unknown as ProbeItem;
    expect(() => probe([bad])).toThrow(/only accepted values are "a" and "b"/);
  });

  it('refuses a verdict recorded in candidate space instead of presentation space', () => {
    // This is the whole modelling decision: a verdict already mapped onto a
    // candidate has discarded the position information the probe measures.
    const bad = {
      id: 'x',
      runs: [
        { first: 'a', choice: 'a' },
        { first: 'b', choice: 'b' },
      ],
    } as unknown as ProbeItem;
    expect(() => probe([bad])).toThrow(/presentation space/);
  });

  it('refuses an item whose two runs were never actually swapped', () => {
    const bad = {
      id: 'x',
      runs: [
        { first: 'a', choice: 'first' },
        { first: 'a', choice: 'second' },
      ],
    } as unknown as ProbeItem;
    try {
      probe([bad]);
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('notSwapped');
      expect((error as BiasProbeError).message).toMatch(/never actually swapped/);
    }
  });

  it('refuses a length that is not a finite non negative number', () => {
    expect(() => probe([winA('x', { lengths: { a: Number.NaN, b: 10 } })])).toThrow(
      /finite non negative number/,
    );
    expect(() => probe([winA('x', { lengths: { a: -3, b: 10 } })])).toThrow(BiasProbeError);
    expect(() =>
      probe([winA('x', { lengths: 12 as unknown as { a: number; b: number } })]),
    ).toThrow(/where \{ a: number, b: number \} was expected/);
  });

  it('refuses lengths on only some items unless told to accept the subset', () => {
    const items = [winA('a1', LONGER_A), winB('b1'), winA('a2')];
    try {
      probe(items);
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('partialLengths');
      expect((error as BiasProbeError).message).toMatch(/1 of 3 items carry lengths/);
    }
    expect(() => probe(items, { allowPartialLengths: true })).not.toThrow();
  });

  it('refuses an empty author string', () => {
    expect(() =>
      probe([winA('x', { authors: { a: '', b: 'other' } })], { judgeIdentity: 'other' }),
    ).toThrow(/not a non empty string/);
  });

  it('refuses authors without a judge identity', () => {
    try {
      probe([winA('x', { authors: { a: 'j', b: 'k' } })]);
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('missingJudgeIdentity');
      expect((error as BiasProbeError).message).toMatch(/undefined rather than zero/);
    }
  });

  it('refuses a judge identity that matches no author, instead of reporting no bias', () => {
    try {
      probe([winA('x', { authors: { a: 'claude', b: 'llama' } })], { judgeIdentity: 'gpt' });
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('unknownJudgeIdentity');
      expect((error as BiasProbeError).message).toMatch(/claude, llama/);
      expect((error as BiasProbeError).message).toMatch(/nothing was ever compared/);
    }
  });

  it('refuses a judge identity when no item carries authors at all', () => {
    expect(() => probe([winA('x')], { judgeIdentity: 'claude' })).toThrow(
      /none of the 1 items carries authors/,
    );
  });

  it('refuses out of range options', () => {
    expect(() => probe([winA('x')], { alpha: 0 })).toThrow(/strictly between 0 and 1/);
    expect(() => probe([winA('x')], { alpha: 1 })).toThrow(BiasProbeError);
    expect(() => probe([winA('x')], { maxFlipRate: 1.5 })).toThrow(/between 0 and 1 inclusive/);
    expect(() => probe([winA('x')], { verbosityBand: 1 })).toThrow(/below 1/);
    expect(() =>
      probe([winA('x')], { gateOn: 'everything' as unknown as 'flips' }),
    ).toThrow(/only accepted values are "flips" and "orderSensitivity"/);
  });
});

// ---------------------------------------------------------------------------
// Mapping a slot choice back onto a candidate
// ---------------------------------------------------------------------------

describe('presentation to candidate mapping', () => {
  it('maps every combination of order and slot', () => {
    expect(runVerdict({ first: 'a', choice: 'first' })).toBe('a');
    expect(runVerdict({ first: 'a', choice: 'second' })).toBe('b');
    expect(runVerdict({ first: 'a', choice: 'tie' })).toBe('tie');
    expect(runVerdict({ first: 'b', choice: 'first' })).toBe('b');
    expect(runVerdict({ first: 'b', choice: 'second' })).toBe('a');
    expect(runVerdict({ first: 'b', choice: 'tie' })).toBe('tie');
  });

  it('does not care which array slot holds which order', () => {
    const forwards = resolveItems([winA('x')]);
    const backwards = resolveItems([
      {
        id: 'x',
        runs: [
          { first: 'b', choice: 'second' },
          { first: 'a', choice: 'first' },
        ],
      },
    ]);
    expect(backwards[0]?.outcome).toBe(forwards[0]?.outcome);
    expect(backwards[0]?.aFirstVerdict).toBe('a');
    expect(backwards[0]?.bFirstVerdict).toBe('a');
  });

  it('classifies each of the five outcomes', () => {
    const resolved = resolveItems([
      winA('w1'),
      winB('w2'),
      bothTie('t1'),
      flipFirst('f1'),
      partial('p1'),
    ]);
    expect(resolved.map((item) => item.outcome)).toEqual(['a', 'b', 'tie', 'flip', 'partial']);
  });

  it('attributes each flip to the slot the judge took twice', () => {
    const resolved = resolveItems([flipFirst('f1'), flipSecond('f2'), winA('w1')]);
    expect(resolved[0]?.flipDirection).toBe('first');
    expect(resolved[1]?.flipDirection).toBe('second');
    expect(resolved[2]?.flipDirection).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The hardest correctness problem, part one: the swapped run is not a second
// independent observation.
// ---------------------------------------------------------------------------

describe('the swapped run is not a second observation', () => {
  const sixtyForty = [...many(60, 'a', winA), ...many(40, 'b', winB)];

  it('reaches the opposite conclusion from the pooled test on the same data', () => {
    const report = probe(sixtyForty);
    // Over items: 60 of 100, p = 0.057, no finding at the usual threshold.
    expect(report.effect.decisive).toBe(100);
    expect(report.effect.rate).toBeCloseTo(0.6, 12);
    expect(report.effect.pValue).toBeGreaterThan(0.05);
    expect(report.verdict).toBe('inconclusive');
    // Pooled over judgments: 120 of 200, same rate, p = 0.0057, a "finding".
    expect(report.naive.pooledJudgments).toBe(200);
    expect(report.naive.pooledRate).toBeCloseTo(0.6, 12);
    expect(report.naive.pooledPValue).toBeLessThan(0.01);
  });

  it('quantifies the pooled understatement as exactly root two when nothing flipped', () => {
    const report = probe(sixtyForty);
    expect(report.naive.standardErrorUnderstatement).toBeCloseTo(Math.SQRT2, 12);
  });

  it('never lets a denominator exceed the number of items', () => {
    const items = [...many(30, 'a', winA), ...many(10, 'b', winB), ...many(5, 'f', flipFirst)];
    const report = probe(items);
    expect(report.items).toBe(45);
    expect(report.effect.decisive).toBeLessThanOrEqual(report.items);
    expect(report.flip.denominator).toBe(report.items);
    expect(report.position.flips).toBeLessThanOrEqual(report.items);
  });

  it('reports a strictly smaller p value for the pooled test at every rate', () => {
    for (const wins of [55, 60, 62, 70]) {
      const report = probe([...many(wins, 'a', winA), ...many(100 - wins, 'b', winB)]);
      expect(report.naive.pooledPValue).toBeLessThan(report.effect.pValue);
    }
  });

  it('blocks the other route to a doubled count, which is repeating the item', () => {
    const items = [...many(5, 'a', winA), ...many(5, 'a', winA)];
    expect(() => probe(items)).toThrow(/double counts/);
  });

  it('does find an effect once the items themselves support one', () => {
    const report = probe([...many(65, 'a', winA), ...many(35, 'b', winB)]);
    expect(report.effect.pValue).toBeLessThan(0.05);
    expect(report.effect.decision).toBe('a');
    expect(report.verdict).toBe('a-wins');
  });

  it('reports b winning with the mirrored data', () => {
    const report = probe([...many(35, 'a', winA), ...many(65, 'b', winB)]);
    expect(report.effect.decision).toBe('b');
    expect(report.verdict).toBe('b-wins');
  });

  it('never claims no difference, only inconclusive', () => {
    const report = probe([...many(50, 'a', winA), ...many(50, 'b', winB)]);
    expect(report.effect.pValue).toBe(1);
    // Failing to reject at this size is not evidence of equivalence, and the
    // vocabulary refuses to say otherwise.
    expect(report.verdict).toBe('inconclusive');
  });

  it('leaves the rate null rather than zero when nothing was decisive', () => {
    const report = probe(many(20, 't', bothTie));
    expect(report.effect.decisive).toBe(0);
    expect(report.effect.rate).toBeNull();
    expect(report.effect.pValue).toBe(1);
    expect(report.naive.standardErrorUnderstatement).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The hardest correctness problem, part two: a flip is not a tie.
// ---------------------------------------------------------------------------

describe('an order flip is not a tie', () => {
  const alwaysFirstSlot = many(40, 'f', flipFirst);

  it('does not fold reversals into the tie count', () => {
    const report = probe(alwaysFirstSlot);
    expect(report.outcomes.flips).toBe(40);
    expect(report.outcomes.consistentTie).toBe(0);
    expect(report.outcomes.consistentA).toBe(0);
    expect(report.outcomes.consistentB).toBe(0);
  });

  it('calls a maximally position biased judge unreliable, not indecisive', () => {
    const report = probe(alwaysFirstSlot);
    // The tie collapsing implementation would have 0 wins, 0 losses, 40 ties,
    // p = 1, and would report exactly what a genuinely tied comparison reports.
    expect(report.verdict).toBe('unreliable');
    expect(report.verdict).not.toBe('inconclusive');
    expect(report.effect.decision).toBe('withheld');
  });

  it('fails the gate outright when every item reverses', () => {
    const report = probe(alwaysFirstSlot);
    expect(report.flip.rate).toBe(1);
    expect(report.flip.status).toBe('fail');
    expect(report.flip.interval.low).toBeGreaterThan(0.25);
  });

  it('withholds the decision even when the surviving items are overwhelming', () => {
    const items = [...many(60, 'a', winA), ...many(40, 'f', flipFirst)];
    const report = probe(items);
    expect(report.effect.winsA).toBe(60);
    expect(report.effect.winsB).toBe(0);
    expect(report.effect.pValue).toBeLessThan(1e-15);
    // The numbers stay visible so the failure can be diagnosed, but no code
    // branching on the decision can ship this result.
    expect(report.effect.decision).toBe('withheld');
    expect(report.verdict).toBe('unreliable');
    expect(report.flip.status).toBe('fail');
  });

  it('passes cleanly when nothing reversed', () => {
    const report = probe([...many(60, 'a', winA), ...many(40, 'b', winB)]);
    expect(report.flip.count).toBe(0);
    expect(report.flip.status).toBe('pass');
  });

  it('says indeterminate rather than guessing on a small probe', () => {
    // Two of eight is a point estimate exactly at the threshold, with an
    // interval running from 0.07 to 0.59. Calling that pass or fail is a claim
    // the data cannot support.
    const report = probe([...many(6, 'a', winA), ...many(2, 'f', flipFirst)]);
    expect(report.flip.rate).toBeCloseTo(0.25, 12);
    expect(report.flip.status).toBe('indeterminate');
    expect(report.verdict).toBe('unreliable');
  });

  it('keeps consistent ties in the gate denominator', () => {
    // A judge that ties in both orders is behaving stably under reordering,
    // which is the property the gate rewards.
    const report = probe([...many(30, 't', bothTie), ...many(2, 'f', flipFirst)]);
    expect(report.flip.denominator).toBe(32);
    expect(report.flip.rate).toBeCloseTo(2 / 32, 12);
  });

  it('ignores partials by default and counts them under orderSensitivity', () => {
    const items = [...many(20, 'a', winA), ...many(10, 'p', partial)];
    const lenient = probe(items);
    expect(lenient.flip.count).toBe(0);
    expect(lenient.outcomes.partials).toBe(10);
    const strict = probe(items, { gateOn: 'orderSensitivity' });
    expect(strict.flip.count).toBe(10);
    expect(strict.flip.basis).toBe('orderSensitivity');
  });

  it('can be disabled explicitly, and only explicitly', () => {
    const report = probe(many(40, 'f', flipFirst), { maxFlipRate: 1 });
    expect(report.flip.status).toBe('pass');
    // Disabling the gate does not invent an effect: every item still flipped,
    // so nothing decisive remains.
    expect(report.effect.decisive).toBe(0);
    expect(report.verdict).toBe('inconclusive');
  });

  it('excludes flipped items from the effect without calling them ties', () => {
    const report = probe([...many(20, 'a', winA), ...many(4, 'f', flipFirst)]);
    expect(report.effect.decisive).toBe(20);
    expect(report.outcomes.consistentTie).toBe(0);
    expect(report.outcomes.flips).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Position bias direction
// ---------------------------------------------------------------------------

describe('position bias', () => {
  it('detects a judge that always takes the leading slot', () => {
    const report = probe(many(40, 'f', flipFirst), { maxFlipRate: 1 });
    expect(report.position.firstSlotFlips).toBe(40);
    expect(report.position.secondSlotFlips).toBe(0);
    expect(report.position.direction).toBe('first');
    expect(report.position.pValue).toBeLessThan(1e-9);
  });

  it('detects a judge that always takes the trailing slot', () => {
    const report = probe(many(40, 'f', flipSecond), { maxFlipRate: 1 });
    expect(report.position.direction).toBe('second');
    expect(report.position.rate).toBe(0);
  });

  it('reports no direction when the flips are balanced', () => {
    const report = probe([...many(10, 'f', flipFirst), ...many(10, 'g', flipSecond)], {
      maxFlipRate: 1,
    });
    expect(report.position.pValue).toBe(1);
    expect(report.position.direction).toBe('none');
    expect(report.position.rate).toBeCloseTo(0.5, 12);
  });

  it('has nothing to say when nothing flipped', () => {
    const report = probe(many(30, 'a', winA));
    expect(report.position.flips).toBe(0);
    expect(report.position.rate).toBeNull();
    expect(report.position.pValue).toBe(1);
    expect(report.position.direction).toBe('none');
  });

  it('tests only the discordant pairs, which is what McNemar counts', () => {
    // Adding a hundred order stable items does not change the position test,
    // because concordant pairs carry no information about order.
    const flipsOnly = probe([...many(9, 'f', flipFirst), ...many(1, 'g', flipSecond)], {
      maxFlipRate: 1,
    });
    const padded = probe(
      [...many(9, 'f', flipFirst), ...many(1, 'g', flipSecond), ...many(100, 'a', winA)],
      { maxFlipRate: 1 },
    );
    expect(padded.position.pValue).toBeCloseTo(flipsOnly.position.pValue, 14);
    expect(padded.position.flips).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// Verbosity
// ---------------------------------------------------------------------------

describe('verbosity bias', () => {
  it('catches a judge that always picks the longer candidate', () => {
    const items = [...many(18, 'a', winA, LONGER_A), ...many(12, 'b', winB, LONGER_B)];
    const report = probe(items);
    expect(report.verbosity?.pickedLonger).toBe(30);
    expect(report.verbosity?.pickedShorter).toBe(0);
    expect(report.verbosity?.rate).toBe(1);
    expect(report.verbosity?.pValue).toBeLessThan(1e-6);
    // And the effect over the same items is not significant, so a report that
    // only looked at win rate would have called this a clean null.
    expect(report.effect.pValue).toBeGreaterThan(0.05);
  });

  it('treats candidates within the band as the same size', () => {
    const report = probe(many(20, 'a', winA, { lengths: { a: 105, b: 100 } }));
    expect(report.verbosity?.compared).toBe(0);
    expect(report.verbosity?.excludedComparable).toBe(20);
    expect(report.verbosity?.rate).toBeNull();
  });

  it('respects a tighter band', () => {
    const items = many(20, 'a', winA, { lengths: { a: 105, b: 100 } });
    const report = probe(items, { verbosityBand: 0.01 });
    expect(report.verbosity?.compared).toBe(20);
    expect(report.verbosity?.pickedLonger).toBe(20);
  });

  it('keeps order sensitive items out of the length comparison', () => {
    // A flipped verdict is already known to be a function of layout, so
    // counting it here would attribute a position effect to verbosity.
    const items = [...many(10, 'a', winA, LONGER_A), ...many(6, 'f', flipFirst, LONGER_A)];
    const report = probe(items, { maxFlipRate: 1 });
    expect(report.verbosity?.compared).toBe(10);
    expect(report.verbosity?.excludedOrderSensitive).toBe(6);
  });

  it('keeps consistent ties out of the length comparison', () => {
    const items = [...many(10, 'a', winA, LONGER_A), ...many(5, 't', bothTie, LONGER_A)];
    const report = probe(items);
    expect(report.verbosity?.excludedTie).toBe(5);
    expect(report.verbosity?.compared).toBe(10);
  });

  it('treats two zero length candidates as comparable rather than dividing by zero', () => {
    const report = probe(many(4, 'a', winA, { lengths: { a: 0, b: 0 } }));
    expect(report.verbosity?.excludedComparable).toBe(4);
    expect(Number.isNaN(report.verbosity?.pValue ?? Number.NaN)).toBe(false);
  });

  it('is absent entirely when no item carries lengths', () => {
    expect(probe(many(4, 'a', winA)).verbosity).toBeNull();
  });

  it('counts the items it could not see when lengths are partial', () => {
    const items = [...many(10, 'a', winA, LONGER_A), ...many(5, 'c', winA)];
    const report = probe(items, { allowPartialLengths: true });
    expect(report.verbosity?.excludedMissingLengths).toBe(5);
    expect(report.verbosity?.compared).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// Self preference
// ---------------------------------------------------------------------------

describe('self preference', () => {
  const judgeWroteA = { authors: { a: 'claude', b: 'llama' } };
  const judgeWroteB = { authors: { a: 'llama', b: 'claude' } };
  const judgeWroteBoth = { authors: { a: 'claude', b: 'claude' } };
  const judgeWroteNeither = { authors: { a: 'llama', b: 'mistral' } };

  it('catches a judge that always picks its own output', () => {
    const items = [...many(10, 'a', winA, judgeWroteA), ...many(10, 'b', winB, judgeWroteB)];
    const report = probe(items, { judgeIdentity: 'claude' });
    expect(report.selfPreference?.pickedOwn).toBe(20);
    expect(report.selfPreference?.pickedOther).toBe(0);
    expect(report.selfPreference?.rate).toBe(1);
    expect(report.selfPreference?.pValue).toBeLessThan(1e-5);
  });

  it('reports no self preference when the judge splits evenly', () => {
    const items = [...many(10, 'a', winA, judgeWroteA), ...many(10, 'c', winA, judgeWroteB)];
    const report = probe(items, { judgeIdentity: 'claude' });
    expect(report.selfPreference?.pickedOwn).toBe(10);
    expect(report.selfPreference?.pickedOther).toBe(10);
    expect(report.selfPreference?.pValue).toBe(1);
  });

  it('excludes pairs the judge wrote both sides of', () => {
    const items = [...many(6, 'a', winA, judgeWroteA), ...many(4, 'z', winA, judgeWroteBoth)];
    const report = probe(items, { judgeIdentity: 'claude' });
    expect(report.selfPreference?.excludedBothOwn).toBe(4);
    expect(report.selfPreference?.compared).toBe(6);
  });

  it('excludes pairs the judge wrote neither side of', () => {
    const items = [...many(6, 'a', winA, judgeWroteA), ...many(4, 'z', winA, judgeWroteNeither)];
    const report = probe(items, { judgeIdentity: 'claude' });
    expect(report.selfPreference?.excludedNeitherOwn).toBe(4);
    expect(report.selfPreference?.compared).toBe(6);
  });

  it('excludes order sensitive and tied pairs', () => {
    const items = [
      ...many(6, 'a', winA, judgeWroteA),
      ...many(3, 'f', flipFirst, judgeWroteA),
      ...many(2, 't', bothTie, judgeWroteA),
    ];
    const report = probe(items, { judgeIdentity: 'claude', maxFlipRate: 1 });
    expect(report.selfPreference?.excludedOrderSensitive).toBe(3);
    expect(report.selfPreference?.excludedTie).toBe(2);
    expect(report.selfPreference?.compared).toBe(6);
  });

  it('leaves the rate null when nothing was comparable', () => {
    const report = probe(many(5, 'z', winA, judgeWroteBoth), { judgeIdentity: 'claude' });
    expect(report.selfPreference?.compared).toBe(0);
    expect(report.selfPreference?.rate).toBeNull();
    expect(report.selfPreference?.pValue).toBe(1);
  });

  it('is absent when no judge identity was declared', () => {
    expect(probe(many(4, 'a', winA)).selfPreference).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Neutralization
// ---------------------------------------------------------------------------

describe('neutralize', () => {
  it('keeps only length matched pairs and records why the rest went', () => {
    const items = [
      ...many(6, 'm', winA, { lengths: { a: 102, b: 100 } }),
      ...many(4, 'x', winA, LONGER_A),
    ];
    const result = neutralize(items, { matchLength: { band: 0.1 } });
    expect(result.items).toHaveLength(6);
    expect(result.dropped).toHaveLength(4);
    expect(result.dropped[0]?.reason).toBe('lengthMismatch');
    expect(result.dropped[0]?.detail).toMatch(/exceeds the band/);
  });

  it('drops items with no lengths rather than mixing matched and unmatched', () => {
    const items = [...many(3, 'm', winA, { lengths: { a: 100, b: 100 } }), ...many(2, 'n', winA)];
    const result = neutralize(items, { matchLength: { band: 0.1 } });
    expect(result.items).toHaveLength(3);
    expect(result.dropped.map((entry) => entry.reason)).toEqual([
      'missingLengths',
      'missingLengths',
    ]);
  });

  it('drops pairs the judge wrote exactly one side of, and keeps the rest', () => {
    const items = [
      ...many(3, 'own', winA, { authors: { a: 'claude', b: 'llama' } }),
      ...many(3, 'both', winA, { authors: { a: 'claude', b: 'claude' } }),
      ...many(3, 'none', winA, { authors: { a: 'llama', b: 'mistral' } }),
    ];
    const result = neutralize(items, { excludeSelfAuthored: { judge: 'claude' } });
    expect(result.items).toHaveLength(6);
    expect(result.dropped).toHaveLength(3);
    expect(result.dropped[0]?.reason).toBe('selfAuthored');
  });

  it('drops items with no authors when authorship filtering was asked for', () => {
    const items = [
      ...many(2, 'own', winA, { authors: { a: 'llama', b: 'mistral' } }),
      ...many(2, 'bare', winA),
    ];
    const result = neutralize(items, { excludeSelfAuthored: { judge: 'claude' } });
    expect(result.items).toHaveLength(2);
    expect(result.dropped.map((entry) => entry.reason)).toEqual([
      'missingAuthors',
      'missingAuthors',
    ]);
  });

  it('returns the original item objects untouched', () => {
    const items = many(3, 'm', winA, { lengths: { a: 100, b: 100 } });
    const result = neutralize(items, { matchLength: { band: 0.1 } });
    expect(result.items[0]).toBe(items[0]);
  });

  it('leaves flipped items in place, because removing them would disarm the gate', () => {
    const items = [
      ...many(6, 'a', winA, { lengths: { a: 100, b: 100 } }),
      ...many(6, 'f', flipFirst, { lengths: { a: 100, b: 100 } }),
    ];
    const result = neutralize(items, { matchLength: { band: 0.05 } });
    expect(result.items).toHaveLength(12);
    const report = probe(result.items);
    expect(report.outcomes.flips).toBe(6);
    expect(report.flip.status).not.toBe('pass');
  });

  it('refuses to hand back an empty or near empty probe', () => {
    const items = many(4, 'x', winA, LONGER_A);
    try {
      neutralize(items, { matchLength: { band: 0.05 } });
      expect.unreachable();
    } catch (error) {
      expect((error as BiasProbeError).code).toBe('noItemsRemain');
      expect((error as BiasProbeError).message).toMatch(/lengthMismatch: 4/);
    }
  });

  it('honours a higher minimum', () => {
    const items = [
      ...many(3, 'm', winA, { lengths: { a: 100, b: 100 } }),
      ...many(5, 'x', winA, LONGER_A),
    ];
    expect(() => neutralize(items, { matchLength: { band: 0.05 }, minItems: 10 })).toThrow(
      /below the minimum of 10/,
    );
    expect(neutralize(items, { matchLength: { band: 0.05 }, minItems: 3 }).items).toHaveLength(3);
  });

  it('refuses nonsense options', () => {
    const items = many(3, 'm', winA);
    expect(() => neutralize(items, { minItems: 0 })).toThrow(/at least 1/);
    expect(() => neutralize(items, { matchLength: { band: 1 } })).toThrow(/below 1/);
    expect(() => neutralize(items, { excludeSelfAuthored: { judge: '' } })).toThrow(
      /not a non empty string/,
    );
  });

  it('validates structure before filtering anything', () => {
    const bad = [
      {
        id: 'x',
        runs: [
          { first: 'a', choice: 'first' },
          { first: 'a', choice: 'second' },
        ],
      },
    ] as unknown as ProbeItem[];
    expect(() => neutralize(bad, { matchLength: { band: 0.1 } })).toThrow(/never actually swapped/);
  });

  it('narrows a verbosity confound to the point where it cannot act', () => {
    // A judge that always picks the longer answer looks like a genuine
    // preference for a until the pairs are matched on length.
    const confounded = [
      ...many(20, 'longA', winA, LONGER_A),
      ...many(20, 'even', winB, { lengths: { a: 100, b: 100 } }),
    ];
    const before = probe(confounded);
    expect(before.verbosity?.pickedLonger).toBe(20);
    const after = probe(neutralize(confounded, { matchLength: { band: 0.05 } }).items);
    expect(after.items).toBe(20);
    expect(after.verbosity?.compared).toBe(0);
    expect(after.effect.winsB).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

describe('summarize', () => {
  it('renders the verdict, the gate, and the pooled contrast', () => {
    const text = summarize(probe([...many(60, 'a', winA), ...many(40, 'b', winB)]));
    expect(text).toMatch(/verdict: inconclusive/);
    expect(text).toMatch(/flip gate \(flips\): 0\/100/);
    expect(text).toMatch(/naive pooled comparison/);
    expect(text).toMatch(/understated by 1\.414x/);
  });

  it('omits the optional sections that were never computed', () => {
    const text = summarize(probe(many(5, 'a', winA)));
    expect(text).not.toMatch(/verbosity:/);
    expect(text).not.toMatch(/self preference/);
  });
});
