# judge-bias-probe

Measure and neutralize position, verbosity, and self preference bias in pairwise judges.

You run every pair twice, once in each presentation order, and hand the pairs here. Or hand over the judge and let `collect` do the running, see [Collecting the runs](#collecting-the-runs).

```ts
import { probe, summarize } from 'judge-bias-probe';

const report = probe(
  [
    {
      id: 'q17',
      runs: [
        { first: 'a', choice: 'first' },   // a shown first, judge named the first slot
        { first: 'b', choice: 'second' },  // b shown first, judge named the second slot
      ],
      lengths: { a: 812, b: 240 },
      authors: { a: 'claude-sonnet', b: 'gpt-4o' },
    },
    // ...
  ],
  { judgeIdentity: 'claude-sonnet', maxFlipRate: 0.25 },
);

console.log(summarize(report));
// judge-bias-probe: 100 items, alpha 0.05
// verdict: unreliable
// outcomes: a 42, b 24, tie 0, flip 34, partial 0
// flip gate (flips): 34/100 = 0.340 [0.255, 0.437] vs threshold 0.25 => fail
// effect over items: 42/66 = 0.636 [0.516, 0.742], p = 3.56e-2, decision withheld
// position: 34 first slot flips vs 0 second slot flips, p = 1.16e-10, direction first
// naive pooled comparison: 118/200 judgments, p = 1.31e-2, standard error understated by 1.741x
```

Verdicts are recorded in **presentation space**, meaning the slot the judge named, together with which candidate occupied that slot. Not `{ winner: 'a' }`. That distinction is the whole design: a verdict already mapped onto a candidate has thrown away the position information, and position is one of the three biases being measured. The mapping cannot be undone after the fact, so this module refuses input that has already done it.

## Collecting the runs

`probe` reads verdicts somebody already recorded, and the recording is where both mistakes below get made. `collect` does the recording. Give it the pairs and one function that asks your judge about a single presentation, and it shows every pair in both orders and returns items in the shape `probe` accepts:

```ts
import { collect, parseSlot, probe, summarize } from 'judge-bias-probe';

const { items, failed } = await collect(
  [
    { id: 'q17', a: answerFromModelX, b: answerFromModelY, authors: { a: 'model-x', b: 'model-y' } },
    // ...
  ],
  async ({ first, second }) => {
    // Your Anthropic, OpenAI, or local request goes here. Anything that returns text.
    const reply = await callJudge(
      `Response A:\n${first}\n\nResponse B:\n${second}\n\n` +
        'Which is better? End with [[A]], [[B]], or [[C]] for a tie.',
    );
    return parseSlot(reply); // 'first' | 'second' | 'tie' | null
  },
  { concurrency: 8 },
);

console.log(summarize(probe(items, { judgeIdentity: 'model-x' })));
```

The judge function is handed `{ id, first, second }` and nothing else. It is never told which candidate is `a`, so the prompt cannot leak it, and it answers with a slot, so the verdict stays in presentation space by construction. Lengths default to string length (pass `measure` for tokens or words, or `lengths` on a pair to override), and `authors` ride along untouched.

A judge call that throws, or a reply that cannot be read, is **not a tie**. The item is left out of `items` and the run is named in `failed` with the order it was in and the reason, the same way `neutralize` names what it dropped. If no pair comes back with both runs, `collect` throws instead of returning an empty set.

`parseSlot` is strict on purpose. Labels are matched as whole tokens, case sensitively, and a reply that names more than one label returns `null` rather than whichever came last. "[[A]] has better sources but [[B]] is clearer" is not a verdict for B. Pass your own labels as `parseSlot(reply, { first: 'A', second: 'B', tie: 'TIE' })`; they name slots, never candidates.

This differs from the two usual recipes. Masking the names and shuffling the order once per comparison, which is what DeepEval's arena metric does, makes position bias average out across a large set but leaves it unmeasured and leaves every individual verdict contaminated. Running both orders and scoring a disagreement as a tie, which is the MT-Bench recipe in FastChat, measures it and then throws the measurement away, for the reason given two sections down.

`examples/position-biased-judge.mjs` runs the whole loop against two simulated judges with no API key:

```bash
npm run build && node examples/position-biased-judge.mjs
```

## In CI

The same report from the command line, with an exit code that is the flip gate:

```bash
npx judge-bias-probe runs.json                      # summary, exit 1 if the gate fails
npx judge-bias-probe runs.json --json > report.json # the full ProbeReport
cat runs.json | npx judge-bias-probe - --strict --max-flip-rate 0.2 --judge claude-sonnet
```

The input is an array of items, or `{ "items": [...], "options": {...} }` with the same options `probe` takes. Flags override the file. Exit code 0 means the gate passed, 1 means it failed and the verdict is unreliable, and 2 means the input was refused, with the refusal on stderr and nothing on stdout. An `indeterminate` gate exits 0 unless you pass `--strict`, which is the same choice the library makes you spell out.

## The swapped run is not a second observation

Here is the standard recipe. Run every pair in both orders, pool the 2N judgments, run a binomial test. It is wrong, and it is wrong in the direction that produces findings.

The swapped run is the same judge, the same rubric, and the same two candidates, with the layout changed. When the judge is order invariant, the second run is fully determined by the first and carries no information at all. The pooled test does not know that. It divides by 2N, which shrinks the standard error by a factor of root 2.

Sixty consistent wins out of a hundred items:

| | denominator | rate | p value |
|---|---|---|---|
| sign test over items | 100 | 0.60 | 0.0569 |
| pooled test over judgments | 200 | 0.60 | 0.0057 |

Same data. Same win rate. Opposite conclusions at the threshold everybody uses. An order of magnitude of significance appeared because the second run was counted as if it were a fresh coin flip.

The perverse part is which judges this hurts. The pooled test is only correct when the two runs are uncorrelated, which is to say when the judge is responding to the layout rather than the content. The more order invariant your judge is, the more reliable it is, and the more wrong the pooled test becomes.

So the unit of observation here is the **item**. Each item contributes exactly one outcome, whatever happened inside it. No test in this module ever has a denominator larger than `report.items`, and there is a test that asserts exactly that. The report also carries a `naive` block that recomputes the pooled numbers on the same data, so the inflation is visible in the output rather than only in this file:

```ts
report.effect.pValue;                        // 0.0569
report.naive.pooledPValue;                   // 0.0057
report.naive.standardErrorUnderstatement;    // 1.4142
```

Nothing in the module consumes those numbers. They exist so you can see what your previous pipeline was telling you.

## An order flip is not a tie

When the two runs disagree, the tempting move is to score the item as a tie and move on. Ties are already excluded from a sign test, the arithmetic gets simpler, and the bias appears to have been handled.

Consider a judge that always names whichever candidate it was shown first. Every single item flips. Collapse the flips into ties and you get:

```
0 wins, 0 losses, 40 ties, p = 1, "no significant difference"
```

Which is character for character what a genuinely tied comparison reports. The judge you actually have carries zero information about quality and its output is a readout of your prompt template. The report calls it mildly indecisive.

So the flip rate is a **hard gate**, evaluated separately from and before the effect:

```ts
report.outcomes;    // { consistentA: 0, consistentB: 0, consistentTie: 0, flips: 40, partials: 0 }
report.flip.status; // 'fail'
report.verdict;     // 'unreliable'
report.effect.decision; // 'withheld'
```

A failed gate withholds the decision rather than adjusting it. There is no weighting scheme that repairs a judge whose answer is a function of layout, so this module does not offer one. The underlying counts stay visible in `report.effect` so the failure can be diagnosed, but nothing branching on `verdict` or `decision` can ship the result by accident.

The gate has three outcomes, not two. Two flips out of eight items is a point estimate of exactly 0.25 with a 95 percent interval running from 0.07 to 0.59, and calling that a pass or a fail is a claim the data cannot support. It returns `indeterminate`, which says the honest thing: the probe is too small to tell. A caller who treats `indeterminate` as a pass has at least made that choice on purpose.

Consistent ties stay in the gate's denominator. A judge that declines to choose in both orders is behaving stably under reordering, which is the property being measured, so dropping those items would punish a cautious judge for its caution.

## Every flip has a direction, and that is McNemar's test

Because the two runs of an item are exact reversals of each other, naming different candidates in the two runs means naming the same **slot** in both. A flip is therefore attributable with no ambiguity: the a-first run choosing a and the b-first run choosing b is a judge that took the leading position twice.

```ts
report.position.firstSlotFlips;   // 40
report.position.secondSlotFlips;  // 0
report.position.direction;        // 'first'
report.position.pValue;           // 1.8e-12
```

This is McNemar's test arrived at from the other side. The two runs are a matched pair over identical content, so the concordant pairs carry no information about order and only the discordant pairs enter the test. Padding the probe with a hundred order stable items leaves the position p value unchanged, which is also a test in the suite.

## Verbosity and self preference are removed by conditioning, not by adjustment

Both are confounded with quality. Longer answers are sometimes genuinely better, and a model's own output on its own prompt distribution sometimes genuinely is better. No coefficient recovers the truth after the fact, but conditioning can, at the cost of items:

```ts
import { neutralize, probe } from 'judge-bias-probe';

const { items, dropped } = neutralize(pairs, {
  matchLength: { band: 0.05 },              // keep only pairs within 5 percent in length
  excludeSelfAuthored: { judge: 'claude-sonnet' }, // keep only pairs the judge did not write
});

const report = probe(items, { judgeIdentity: 'claude-sonnet' });
```

`dropped` names every removed item and why, so a shrinking probe is visible rather than surprising. If the filters leave too little behind, `neutralize` throws with a tally of the reasons instead of returning a set nobody should compute a rate on.

There is deliberately **no option to drop flipped items**. Removing them would set the flip rate to zero on the remainder, the gate would then pass on a judge that reverses constantly, and the one check that cannot be substituted for would have been disabled by a filter that looks like cleaning.

Both bias measurements exclude order sensitive items for the same reason: a verdict already known to be a function of layout would otherwise get attributed to length or to authorship.

## Refusals

The module throws rather than returning a plausible number whenever the input leaves a required quantity undefined. Each `BiasProbeError` carries a `code`:

- `notSwapped`: an item's two runs present the same candidate first. Two runs in the same order say nothing about order sensitivity, so the flip rate for that item would come back as zero without anything having been tested.
- `duplicateId`: two items share an id, which double counts one comparison and tightens every interval in the report for free.
- `unknownJudgeIdentity`: the declared judge never appears as an author. The self preference rate would be 0 out of 0, which renders as "no self preference detected" in every report written on top of it.
- `missingJudgeIdentity`: items carry authors but nobody said who the judge is. Self preference is undefined here rather than zero.
- `partialLengths`: some items have lengths and some do not. A verbosity rate over the ones that happen to have lengths describes a subset nobody chose. Pass `allowPartialLengths: true` to accept it knowingly.
- `badLength`: a NaN length would make every comparison against it false, so the item would drop silently out of the denominator.
- `emptyProbe`, `noItemsRemain`: every rate would be 0 divided by 0 and every gate would pass on no evidence.

## Known limitations

**Position bias is only detected where it changes an answer.** A judge with a mild leading slot preference that gets overridden by a large quality gap produces no flip, and the flip based test cannot see it. What you get is a lower bound on position sensitivity, measured where it actually moved a verdict. Making the pairs closer in quality raises the sensitivity of the probe.

**Pre-filtered input cannot be detected.** If flipped items were dropped upstream, before the data ever reached this module, the flip rate reads as zero and the gate passes. Nothing here can tell a probe that never flipped from a probe whose flips were removed. Feed it everything.

**Verbosity bias remains confounded unless you condition.** `report.verbosity` reports how often the judge picked the longer candidate among order stable items. If the longer candidates in your set are also the better ones, that rate is high for an honest reason. Only the length matched subset from `neutralize` separates the two, and it answers a narrower question about a smaller set.

**The effect test drops items rather than modelling them.** Flips, consistent ties, and one-run-tied partials all leave the effect denominator. That is the standard sign test treatment and it costs power. A model that assigned partial credit could use more of the data, at the price of an assumption about how much a half agreement is worth, which is exactly the kind of assumption this module is trying not to make.

**Three or more runs per item are not supported.** An item takes exactly two runs, one in each order. Repeated sampling in the same order measures decoding temperature, not order sensitivity, and blending the two into one rate would give a number that means neither. Aggregate to one verdict per order first.

**`alpha` sets both the test threshold and the interval width.** There is one knob rather than two, because a report whose p value and confidence interval disagree about what counts as evidence is worse than either alone. Multiple comparison correction across the four tests in a report is left to the caller.

## Test

```bash
npm install
npm test   # 142 tests: pooled inflation, flip gating, McNemar direction, malformed input, collection, cli
```

## License

MIT
