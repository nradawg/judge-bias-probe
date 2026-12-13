import { describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../src/cli.js';
import { probe, type ProbeItem, type Slot } from '../src/index.js';

function mk(id: string, aFirst: Slot, bFirst: Slot): ProbeItem {
  return {
    id,
    runs: [
      { first: 'a', choice: aFirst },
      { first: 'b', choice: bFirst },
    ],
  };
}
const many = (n: number, prefix: string, aFirst: Slot, bFirst: Slot): ProbeItem[] =>
  Array.from({ length: n }, (_, i) => mk(`${prefix}${i}`, aFirst, bFirst));

const stable = many(40, 'w', 'first', 'second');
const flippy = many(40, 'f', 'first', 'first');
const small = [...many(6, 'w', 'first', 'second'), ...many(2, 'f', 'first', 'first')];

function io(files: Record<string, unknown>, stdin?: unknown): CliIo {
  return {
    readFile: (path) => {
      if (!(path in files)) throw new Error(`ENOENT: no such file, open '${path}'`);
      const value = files[path];
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    readStdin: () => (typeof stdin === 'string' ? stdin : JSON.stringify(stdin)),
  };
}

describe('cli exit code is the flip gate', () => {
  it('exits 0 and prints the summary when the gate passes', () => {
    const result = runCli(['runs.json'], io({ 'runs.json': stable }));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('verdict: a-wins');
    expect(result.stderr).toBe('');
  });

  it('exits 1 when the gate fails, and still prints the report', () => {
    const result = runCli(['runs.json'], io({ 'runs.json': flippy }));
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('verdict: unreliable');
  });

  it('an indeterminate gate exits 0 by default and 1 under --strict', () => {
    expect(probe(small).flip.status).toBe('indeterminate');
    expect(runCli(['runs.json'], io({ 'runs.json': small })).code).toBe(0);
    expect(runCli(['runs.json', '--strict'], io({ 'runs.json': small })).code).toBe(1);
  });

  it('--json prints the same report probe returns', () => {
    const result = runCli(['--json', 'runs.json'], io({ 'runs.json': stable }));
    expect(JSON.parse(result.stdout)).toEqual(JSON.parse(JSON.stringify(probe(stable))));
  });

  it('reads standard input with -', () => {
    const result = runCli(['-'], io({}, flippy));
    expect(result.code).toBe(1);
  });
});

describe('cli options', () => {
  it('takes options from the file and lets flags override them', () => {
    const file = { items: flippy, options: { maxFlipRate: 0.99 } };
    const fromFile = runCli(['runs.json', '--json'], io({ 'runs.json': file }));
    expect(JSON.parse(fromFile.stdout).flip.threshold).toBe(0.99);
    const overridden = runCli(
      ['runs.json', '--json', '--max-flip-rate', '0.1', '--alpha', '0.01'],
      io({ 'runs.json': file }),
    );
    const report = JSON.parse(overridden.stdout);
    expect(report.flip.threshold).toBe(0.1);
    expect(report.alpha).toBe(0.01);
    expect(overridden.code).toBe(1);
  });

  it('passes --judge through as judgeIdentity', () => {
    const authored = stable.map((item) => ({ ...item, authors: { a: 'judge', b: 'other' } }));
    const without = runCli(['runs.json'], io({ 'runs.json': authored }));
    expect(without.code).toBe(2);
    expect(without.stderr).toContain('missingJudgeIdentity');
    const withJudge = runCli(['runs.json', '--judge', 'judge', '--json'], io({ 'runs.json': authored }));
    expect(withJudge.code).toBe(0);
    expect(JSON.parse(withJudge.stdout).selfPreference).not.toBeNull();
  });

  it('prints usage for --help and exits 0', () => {
    const result = runCli(['--help'], io({}));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('usage: judge-bias-probe');
  });
});

describe('cli exits 2 rather than printing a report it could not compute', () => {
  const cases: [string, string[], CliIo, string][] = [
    ['no input', [], io({}), 'usage:'],
    ['two inputs', ['a.json', 'b.json'], io({}), 'expected one input'],
    ['an unknown option', ['runs.json', '--verbose'], io({ 'runs.json': stable }), 'unknown option'],
    ['an option missing its value', ['runs.json', '--alpha'], io({ 'runs.json': stable }), 'needs a value'],
    ['a missing file', ['nope.json'], io({}), 'could not read nope.json'],
    ['invalid JSON', ['runs.json'], io({ 'runs.json': '{not json' }), 'not valid JSON'],
    ['JSON of the wrong shape', ['runs.json'], io({ 'runs.json': { runs: [] } }), 'must be an array'],
    ['options that are not an object', ['runs.json'], io({ 'runs.json': { items: stable, options: 3 } }), '"options"'],
    ['an empty probe', ['runs.json'], io({ 'runs.json': [] }), 'emptyProbe'],
    ['a non numeric threshold', ['runs.json', '--max-flip-rate', 'low'], io({ 'runs.json': stable }), 'badOption'],
    ['an empty threshold', ['runs.json', '--max-flip-rate', ''], io({ 'runs.json': stable }), 'badOption'],
    ['an item that was not swapped', ['runs.json'], io({ 'runs.json': [{ id: 'x', runs: [{ first: 'a', choice: 'first' }, { first: 'a', choice: 'first' }] }] }), 'notSwapped'],
  ];
  for (const [name, args, files, expected] of cases) {
    it(name, () => {
      const result = runCli(args, files);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(expected);
    });
  }
});
