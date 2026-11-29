import test from 'node:test';
import assert from 'node:assert/strict';
import * as diag from '../src/diagnostics.ts';
import { isImportant, isFailure } from '../src/families/util.ts';
import { compressOutput } from '../src/compress.ts';
import { parseOptions } from '../src/config.ts';

test('WP03: classifyDiagnosticLine classifies each semantic diagnostic kind deterministically', () => {
  const classify = (diag as any).classifyDiagnosticLine;
  assert.equal(typeof classify, 'function', 'classifyDiagnosticLine must be exported from src/diagnostics.ts');
  assert.equal(classify('CVE-2025-12345 critical vulnerability in foo'), 'security');
  assert.equal(classify('EACCES: permission denied, open /etc/shadow'), 'denied');
  assert.equal(classify('[Process exited with code 2]'), 'exit');
  assert.equal(classify('error TS2345: Argument of type string is not assignable'), 'error');
  assert.equal(classify('  at runTask (src/runner.ts:42:10)'), 'stack');
  assert.equal(classify('  File "app/main.py", line 18, in <module>'), 'stack');
  assert.equal(classify('Caused by: java.lang.IllegalStateException'), 'stack');
  assert.equal(classify('DeprecationWarning: Buffer() is deprecated'), 'warning');
  assert.equal(classify('Tests: 14 passed, 14 total'), 'summary');
  assert.equal(classify('src/index.ts:19:4'), 'anchor');
  assert.equal(classify('Installing dependencies...'), 'none');
});

test('WP03: extractDiagnosticManifest tracks multiplicity, exit codes, and excludes bare success anchors when requested', () => {
  const extract = (diag as any).extractDiagnosticManifest;
  const preserved = (diag as any).manifestPreserved;
  assert.equal(typeof extract, 'function');
  assert.equal(typeof preserved, 'function');

  const raw = [
    '✓ src/ok.test.ts:10 passed',
    'error TS2322: Type number is not assignable to string',
    'error TS2322: Type number is not assignable to string',
    'error TS7006: Parameter x implicitly has an any type',
    '  at checkFile (src/check.ts:88:3)',
    'Warning: unused import',
    'Tests: 1 passed, 2 failed',
    '[Process exited with code 1]',
  ].join('\n');

  const m = extract(raw, { excludeSuccessAnchors: true });
  assert.equal(m.hasFailure, true);
  assert.equal(m.errorCount, 3);
  assert.equal(m.warningCount, 1);
  assert.equal(m.stackCount, 1);
  assert.equal(m.summaryCount, 1);
  assert.deepEqual(m.exitCodes, [1]);
  assert.equal(m.importantLines.includes('✓ src/ok.test.ts:10 passed'), false);

  // Full copy preserves manifest
  assert.equal(preserved(m, raw), true);
  // Dropping one distinct error fails
  assert.equal(preserved(m, raw.replace('error TS7006: Parameter x implicitly has an any type\n', '')), false);
  // Mutating exit code 1 -> 0 fails
  assert.equal(preserved(m, raw.replace('code 1', 'code 0')), false);
  // Dropping summary fails
  assert.equal(preserved(m, raw.replace('Tests: 1 passed, 2 failed\n', '')), false);
});

test('WP03: families/util.ts agrees with unified diagnostics on security, timeout, and permission denied lines', () => {
  for (const line of [
    'operation timed out after 30s',
    'Permission denied (publickey)',
    'CVE-2025-99999 high severity advisory',
    'Process killed by signal SIGKILL',
  ]) {
    assert.equal(isFailure(line), true, `families/util isFailure must match: ${line}`);
    assert.equal(isImportant(line), true, `families/util isImportant must match: ${line}`);
  }
});

test('WP03: compressOutput never accepts candidate that drops exit notice or distinct failure on failing command', () => {
  const opts = parseOptions({ minOutputChars: 200, maxOutputLines: 40, maxOutputChars: 4000 });
  const text = [
    ...Array.from({ length: 80 }, (_, i) => `info step ${i + 1}: compiling module_${i}.ts`),
    'error TS2304: Cannot find name Foo',
    'error TS2339: Property bar does not exist on type Baz',
    'Found 2 errors.',
    '[Process exited with code 2]',
  ].join('\n');
  const res = compressOutput({ command: 'tsc --noEmit', text, exitCode: 2, options: opts });
  assert.equal(res.changed, true);
  assert.match(res.text, /TS2304/);
  assert.match(res.text, /TS2339/);
  assert.match(res.text, /Found 2 errors/);
  assert.match(res.text, /Process exited with code 2/);
});
