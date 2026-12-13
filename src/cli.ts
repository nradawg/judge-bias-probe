/**
 * judge-bias-probe / cli
 *
 * JSON in, report out, and an exit code a CI job can branch on. The gate is
 * the point: a pipeline that prints the flip rate and exits 0 either way has
 * not gated anything.
 *
 * Everything here is a pure function of the arguments and the file contents.
 * The file reading and the process exit live in bin/judge-bias-probe.mjs, so
 * this module needs nothing from Node and can be tested without spawning one.
 */

import { BiasProbeError } from './errors.js';
import { probe, summarize, type ProbeOptions } from './probe.js';
import type { ProbeItem } from './verdict.js';

export interface CliIo {
  /** Returns the contents of the file at `path` as text. */
  readonly readFile: (path: string) => string;
  /** Returns everything on standard input as text. */
  readonly readStdin: () => string;
}

export interface CliResult {
  /** 0 the gate passed, 1 the gate did not pass, 2 the input could not be probed. */
  readonly code: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

export const CLI_USAGE = `usage: judge-bias-probe <runs.json | -> [options]

Reads probe items as JSON, either an array of items or { "items": [...], "options": {...} },
and prints the report. Use - to read standard input.

options:
  --json                  print the full report as JSON instead of the summary
  --strict                exit 1 when the flip gate is indeterminate, not only when it fails
  --judge <identity>      author string identifying the judge (judgeIdentity)
  --max-flip-rate <n>     flip rate allowed before verdicts stop being usable (maxFlipRate)
  --alpha <n>             significance level for every test and interval (alpha)
  --help                  print this text

exit codes:
  0  the flip gate passed (or was indeterminate without --strict)
  1  the flip gate failed, so the verdict is unreliable
  2  the input could not be read or was refused
`;

function fail(message: string): CliResult {
  return { code: 2, stdout: '', stderr: `${message}\n` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function runCli(args: readonly string[], io: CliIo): CliResult {
  let path: string | undefined;
  let json = false;
  let strict = false;
  const overrides: { judgeIdentity?: string; maxFlipRate?: number; alpha?: number } = {};

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === '--help' || arg === '-h') return { code: 0, stdout: CLI_USAGE, stderr: '' };
    if (arg === '--json') {
      json = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--judge' || arg === '--max-flip-rate' || arg === '--alpha') {
      const value = args[i + 1];
      if (value === undefined) return fail(`judge-bias-probe: ${arg} needs a value.\n\n${CLI_USAGE}`);
      i += 1;
      if (arg === '--judge') {
        overrides.judgeIdentity = value;
      } else {
        // Number('') is 0, which would read as a real threshold. NaN is refused by probe.
        const parsed = value.trim() === '' ? Number.NaN : Number(value);
        if (arg === '--alpha') overrides.alpha = parsed;
        else overrides.maxFlipRate = parsed;
      }
    } else if (arg !== '-' && arg.startsWith('-')) {
      return fail(`judge-bias-probe: unknown option ${arg}.\n\n${CLI_USAGE}`);
    } else if (path !== undefined) {
      return fail(`judge-bias-probe: expected one input, got ${path} and ${arg}.\n\n${CLI_USAGE}`);
    } else {
      path = arg;
    }
  }
  if (path === undefined) return fail(CLI_USAGE);

  let text: string;
  try {
    text = path === '-' ? io.readStdin() : io.readFile(path);
  } catch (error) {
    return fail(
      `judge-bias-probe: could not read ${path === '-' ? 'standard input' : path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail(
      `judge-bias-probe: ${path === '-' ? 'standard input' : path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let items: unknown;
  let fileOptions: Record<string, unknown> = {};
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed) && 'items' in parsed) {
    items = parsed['items'];
    const options = parsed['options'];
    if (options !== undefined && !isRecord(options)) {
      return fail('judge-bias-probe: "options" in the input must be an object when present.');
    }
    fileOptions = options ?? {};
  } else {
    return fail(
      'judge-bias-probe: the input must be an array of items or an object { "items": [...], "options": {...} }.',
    );
  }

  try {
    const report = probe(items as readonly ProbeItem[], {
      ...(fileOptions as ProbeOptions),
      ...overrides,
    });
    const gateFailed =
      report.flip.status === 'fail' || (strict && report.flip.status === 'indeterminate');
    return {
      code: gateFailed ? 1 : 0,
      stdout: json ? `${JSON.stringify(report, null, 2)}\n` : `${summarize(report)}\n`,
      stderr: '',
    };
  } catch (error) {
    if (error instanceof BiasProbeError) return fail(`${error.message} (${error.code})`);
    throw error;
  }
}
