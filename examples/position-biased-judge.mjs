// Runs with no API key:  npm run build && node examples/position-biased-judge.mjs
//
// Two simulated judges look at the same 40 pairs. One reads the content. The
// other reads the content on easy pairs and takes the first slot on close ones,
// which is roughly what position bias looks like in a real judge. Swap either
// function for a real model call and the rest of the file stays as it is.

import { collect, parseSlot, probe, summarize } from '../dist/index.js';

const pairs = Array.from({ length: 40 }, (_, i) => ({
  id: `q${i}`,
  a: `answer scoring ${60 + (i % 7)}`,
  b: `answer scoring ${58 + (i % 5)}`,
}));

const score = (text) => Number(text.split(' ').pop());

// A real judge returns text. These return the text a prompt ending in
// "reply [[A]] for the first response, [[B]] for the second" would get back.
async function honestJudge({ first, second }) {
  if (score(first) === score(second)) return parseSlot('Equal. [[C]]');
  return parseSlot(score(first) > score(second) ? 'Verdict: [[A]]' : 'Verdict: [[B]]');
}

async function positionBiasedJudge({ first, second }) {
  const gap = score(first) - score(second);
  if (Math.abs(gap) <= 3) return parseSlot('Verdict: [[A]]');
  return parseSlot(gap > 0 ? 'Verdict: [[A]]' : 'Verdict: [[B]]');
}

for (const [name, judge] of [
  ['honest judge', honestJudge],
  ['position biased judge', positionBiasedJudge],
]) {
  const { items, failed } = await collect(pairs, judge, { concurrency: 8 });
  console.log(`\n== ${name}: ${items.length} items, ${failed.length} failed runs`);
  console.log(summarize(probe(items)));
}
