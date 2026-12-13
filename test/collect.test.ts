import { describe, expect, it } from 'vitest';
import {
  BiasProbeError,
  collect,
  parseSlot,
  probe,
  type CollectPair,
  type Presentation,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Builders. Candidate a is always the string "good <id>" and b is "bad <id>",
// so a judge that reads content can be written in one line.
// ---------------------------------------------------------------------------

function pairs(n: number, extra: Partial<CollectPair> = {}): CollectPair[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    a: `good q${i}`,
    b: `bad q${i} with padding`,
    ...extra,
  }));
}

/** Reads the content and ignores the layout. */
const honest = ({ first }: Presentation): 'first' | 'second' =>
  first.startsWith('good') ? 'first' : 'second';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof BiasProbeError ? error.code : `not a BiasProbeError: ${String(error)}`;
  }
  return undefined;
}

async function rejectionCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof BiasProbeError ? error.code : `not a BiasProbeError: ${String(error)}`;
  }
  return undefined;
}

describe('collect shows every pair in both orders', () => {
  it('calls the judge exactly twice per pair, once with each candidate first', async () => {
    const seen: Presentation[] = [];
    await collect(pairs(3), (p) => {
      seen.push(p);
      return 'tie';
    });
    expect(seen).toHaveLength(6);
    for (const id of ['q0', 'q1', 'q2']) {
      const mine = seen.filter((p) => p.id === id);
      expect(mine.map((p) => p.first).sort()).toEqual([`bad ${id} with padding`, `good ${id}`]);
      for (const p of mine) expect(p.first).not.toBe(p.second);
    }
  });

  it('hands the judge nothing that says which candidate is which', async () => {
    let keys: string[] = [];
    await collect(pairs(1), (p) => {
      keys = Object.keys(p).sort();
      return 'tie';
    });
    expect(keys).toEqual(['first', 'id', 'second']);
  });

  it('records choices in presentation space, as [a first, b first]', async () => {
    const { items } = await collect(pairs(2), honest);
    expect(items[0]?.runs).toEqual([
      { first: 'a', choice: 'first' },
      { first: 'b', choice: 'second' },
    ]);
  });

  it('an order invariant judge comes out as consistent wins with no flips', async () => {
    const { items, failed } = await collect(pairs(30), honest);
    const report = probe(items);
    expect(failed).toEqual([]);
    expect(report.outcomes.consistentA).toBe(30);
    expect(report.outcomes.flips).toBe(0);
    expect(report.verdict).toBe('a-wins');
  });

  it('a judge that always names the first slot comes out as unreliable, not tied', async () => {
    const { items } = await collect(pairs(30), () => 'first');
    const report = probe(items);
    expect(report.outcomes.flips).toBe(30);
    expect(report.position.direction).toBe('first');
    expect(report.flip.status).toBe('fail');
    expect(report.verdict).toBe('unreliable');
  });

  it('accepts an async judge and keeps the items in input order whatever finishes first', async () => {
    const release: (() => void)[] = [];
    const judge = (p: Presentation): Promise<'first' | 'second'> =>
      new Promise((resolve) => release.push(() => resolve(honest(p))));
    const pending = collect(pairs(4), judge, { concurrency: 8 });
    await Promise.resolve();
    expect(release).toHaveLength(8);
    for (const go of release.reverse()) go();
    const { items } = await pending;
    expect(items.map((item) => item.id)).toEqual(['q0', 'q1', 'q2', 'q3']);
  });

  it('never has more calls in flight than the concurrency allows', async () => {
    let inFlight = 0;
    let peak = 0;
    const judge = async (): Promise<'tie'> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      await Promise.resolve();
      inFlight -= 1;
      return 'tie';
    };
    await collect(pairs(10), judge, { concurrency: 3 });
    expect(peak).toBe(3);
    await collect(pairs(10), judge);
    expect(peak).toBe(4);
  });
});

describe('collect carries lengths and authors through', () => {
  it('measures string candidates by length unless told otherwise', async () => {
    const { items } = await collect([{ id: 'x', a: 'four', b: 'sixsix' }], () => 'tie');
    expect(items[0]?.lengths).toEqual({ a: 4, b: 6 });
  });

  it('uses measure when given, and explicit lengths over both', async () => {
    const words = (s: string): number => s.split(' ').length;
    const { items } = await collect(
      [
        { id: 'x', a: 'one two three', b: 'one' },
        { id: 'y', a: 'one two three', b: 'one', lengths: { a: 70, b: 9 } },
      ],
      () => 'tie',
      { measure: words },
    );
    expect(items[0]?.lengths).toEqual({ a: 3, b: 1 });
    expect(items[1]?.lengths).toEqual({ a: 70, b: 9 });
  });

  it('leaves lengths off non string candidates rather than inventing a size', async () => {
    const { items } = await collect([{ id: 'x', a: { text: 'p' }, b: { text: 'q' } }], () => 'tie');
    expect(items[0]).not.toHaveProperty('lengths');
  });

  it('feeds verbosity and self preference in the report', async () => {
    const authors = { a: 'judge-model', b: 'other-model' };
    const { items } = await collect(pairs(12, { authors }), honest);
    const report = probe(items, { judgeIdentity: 'judge-model' });
    expect(items[0]?.authors).toEqual(authors);
    expect(report.verbosity).not.toBeNull();
    expect(report.selfPreference).not.toBeNull();
  });
});

describe('a failed judge call is neither a tie nor a flip', () => {
  it('drops the item, names the run, and keeps everything else', async () => {
    const judge = (p: Presentation): 'first' | 'second' => {
      if (p.id === 'q1' && p.first.startsWith('bad')) throw new Error('rate limited');
      return honest(p);
    };
    const { items, failed } = await collect(pairs(3), judge);
    expect(items.map((item) => item.id)).toEqual(['q0', 'q2']);
    expect(failed).toEqual([
      { id: 'q1', first: 'b', reason: 'judgeThrew', message: 'rate limited' },
    ]);
  });

  it('treats an unreadable answer as a failure, including null from parseSlot', async () => {
    const judge = (p: Presentation) =>
      p.id === 'q0' ? parseSlot('I cannot decide between these.') : (('a' as unknown) as 'first');
    const { items, failed } = await collect([...pairs(2), { id: 'ok', a: 'x', b: 'y' }], (p) =>
      p.id === 'ok' ? 'tie' : judge(p),
    );
    expect(items.map((item) => item.id)).toEqual(['ok']);
    expect(failed.map((f) => f.reason)).toEqual(['badChoice', 'badChoice', 'badChoice', 'badChoice']);
    expect(failed[2]?.message).toContain('"a"');
  });

  it('rejects when no pair came back with both runs', async () => {
    const code = await rejectionCode(
      collect(pairs(3), () => {
        throw new Error('down');
      }),
    );
    expect(code).toBe('noItemsRemain');
  });
});

describe('collect refuses input it could not probe', () => {
  it('zero pairs', async () => {
    expect(await rejectionCode(collect([], honest))).toBe('emptyProbe');
  });
  it('something that is not an array', async () => {
    expect(await rejectionCode(collect({} as unknown as CollectPair[], honest))).toBe('invalidInput');
  });
  it('a pair without an id or without a candidate', async () => {
    const noId = [{ a: 'x', b: 'y' }] as unknown as CollectPair[];
    const noB = [{ id: 'x', a: 'x' }] as unknown as CollectPair[];
    expect(await rejectionCode(collect(noId, honest))).toBe('invalidInput');
    expect(await rejectionCode(collect(noB, honest))).toBe('invalidInput');
  });
  it('duplicate ids, before any judge call is spent', async () => {
    let calls = 0;
    const code = await rejectionCode(
      collect([...pairs(2), ...pairs(1)], () => {
        calls += 1;
        return 'tie';
      }),
    );
    expect(code).toBe('duplicateId');
    expect(calls).toBe(0);
  });
  it('a judge that is not a function', async () => {
    expect(await rejectionCode(collect(pairs(1), 'first' as unknown as () => 'first'))).toBe(
      'invalidInput',
    );
  });
  it('a concurrency that is not a positive whole number', async () => {
    for (const concurrency of [0, -1, 1.5, Number.NaN]) {
      expect(await rejectionCode(collect(pairs(1), honest, { concurrency }))).toBe('badOption');
    }
  });
});

describe('parseSlot', () => {
  it('reads the default bracketed labels', () => {
    expect(parseSlot('Reasoning... Verdict: [[A]]')).toBe('first');
    expect(parseSlot('[[B]]')).toBe('second');
    expect(parseSlot('Both are equally good. [[C]]')).toBe('tie');
  });
  it('accepts the same label repeated', () => {
    expect(parseSlot('[[A]] is stronger. Final: [[A]]')).toBe('first');
  });
  it('returns null when the reply names more than one slot, rather than taking the last', () => {
    expect(parseSlot('[[A]] has better sources but [[B]] is clearer. [[B]]')).toBeNull();
  });
  it('returns null when no label is present, or the input is not a string', () => {
    expect(parseSlot('I prefer the first response.')).toBeNull();
    expect(parseSlot('')).toBeNull();
    expect(parseSlot(undefined as unknown as string)).toBeNull();
  });
  it('matches custom labels on whole tokens and case sensitively', () => {
    const labels = { first: 'A', second: 'B', tie: 'TIE' };
    expect(parseSlot('Answer: A', labels)).toBe('first');
    expect(parseSlot('B.', labels)).toBe('second');
    expect(parseSlot('TIE', labels)).toBe('tie');
    expect(parseSlot('a better answer overall: B', labels)).toBe('second');
    expect(parseSlot('BASELINE', labels)).toBeNull();
    expect(parseSlot('A or B', labels)).toBeNull();
  });
  it('does not offer a tie when no tie label is given', () => {
    expect(parseSlot('TIE', { first: 'A', second: 'B' })).toBeNull();
  });
  it('refuses labels that could not be told apart', () => {
    expect(codeOf(() => parseSlot('A', { first: 'A', second: 'A' }))).toBe('badOption');
    expect(codeOf(() => parseSlot('A', { first: '', second: 'B' }))).toBe('badOption');
  });
});
