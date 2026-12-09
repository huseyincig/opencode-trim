import test from 'node:test';
import assert from 'node:assert/strict';
import * as compressMod from '../src/compress.ts';
import { FAMILIES } from '../src/families/index.ts';
import { parseOptions } from '../src/config.ts';

const opts = parseOptions({ minOutputChars: 200, maxOutputLines: 120, maxOutputChars: 12000 });

test('WP04: normalizeTerminalText collapses CR progress frames, strips OSC/DCS, and preserves diagnostic frames', () => {
  const norm = (compressMod as any).normalizeTerminalText;
  assert.equal(typeof norm, 'function', 'normalizeTerminalText must be exported');

  // Progress bar overwritten with lone CR collapses to final frame, keeping CRLF intact
  const progress = 'Starting build\r\nDownloading 10%\rDownloading 50%\rDownloading 100%\r\nDone\r\n';
  const out = norm(progress);
  assert.equal(out, 'Starting build\nDownloading 100%\nDone\n');

  // Diagnostic CR frame is NEVER swallowed by a later benign CR frame
  const withDiag = 'Error: checksum mismatch\rDownloading 100%\n';
  const outDiag = norm(withDiag);
  assert.match(outDiag, /Error: checksum mismatch/);
  assert.match(outDiag, /Downloading 100%/);

  // OSC 8 hyperlink / title and DCS sequences stripped cleanly
  const osc = '\x1b]0;Window Title\x07\x1b]8;;https://example.com\x1b\\link text\x1b]8;;\x1b\\\n\x1bP1$r0m\x1b\\ok\n';
  assert.equal(norm(osc), 'link text\nok\n');

  // Backspace spinner overwrite
  assert.equal(norm('-\x08\\\x08|\x08/\x08done\n'), 'done\n');
});

test('WP04: foldTemplateRuns folds repetitive variable-value log lines while preserving distinct error prefixes and first/last samples', () => {
  const fold = (compressMod as any).foldTemplateRuns;
  assert.equal(typeof fold, 'function', 'foldTemplateRuns must be exported');

  const log = [
    'start job',
    ...Array.from({ length: 12 }, (_, i) => `worker: processed batch=${i + 1} duration=${100 + i}ms id=0x${(0x1000 + i).toString(16)}`),
    'error_code_A: failed item=1',
    'error_code_B: failed item=2',
    'error_code_C: failed item=3',
    'error_code_D: failed item=4',
    'error_code_E: failed item=5',
    'error_code_F: failed item=6',
    'end job',
  ].join('\n');

  const folded = fold(log);
  assert.match(folded, /worker: processed batch=1 /);
  assert.match(folded, /worker: processed batch=12 /);
  assert.match(folded, /\[10 similar lines omitted\]/);
  // Distinct error codes/prefixes MUST all survive untouched
  for (const code of ['error_code_A', 'error_code_B', 'error_code_C', 'error_code_D', 'error_code_E', 'error_code_F']) {
    assert.ok(folded.includes(code), `must preserve distinct error line ${code}`);
  }
});

test('WP04: new command families (mypy, next, gh, find, ls, tree) are registered and compress safely', () => {
  const ids = new Set(FAMILIES.map((f) => f.id));
  for (const id of ['mypy', 'next', 'gh', 'find', 'ls', 'tree']) {
    assert.equal(ids.has(id), true, `family ${id} must be registered`);
  }

  // 1. mypy: drops verbose checking chatter, keeps error + summary
  const mypyOut = [
    ...Array.from({ length: 40 }, (_, i) => `LOG:  Checking module pkg.sub_${i} (cache miss)`),
    'src/app.py:42: error: Incompatible return value type (got "str", expected "int")  [return-value]',
    'Found 1 error in 1 file (checked 40 source files)',
  ].join('\n');
  const mypyRes = compressMod.compressOutput({ command: 'mypy src --verbose', text: mypyOut, exitCode: 1, options: opts });
  assert.equal(mypyRes.changed, true);
  assert.equal(mypyRes.reason, 'family:mypy');
  assert.match(mypyRes.text, /Incompatible return value type/);
  assert.match(mypyRes.text, /Found 1 error/);

  // 2. next build: folds progress chatter, keeps routes + warnings/errors
  const nextOut = [
    '  ▲ Next.js 15.1.0',
    ...Array.from({ length: 40 }, (_, i) => `   Compiling /route-${i} ...`),
    '⚠ Warning: Dynamic server usage in /api/stats',
    'Route (app)                              Size     First Load JS',
    '┌ ○ /                                    4.2 kB         92 kB',
    '✓ Compiled successfully',
  ].join('\n');
  const nextRes = compressMod.compressOutput({ command: 'next build', text: nextOut, exitCode: 0, options: opts });
  assert.equal(nextRes.changed, true);
  assert.equal(nextRes.reason, 'family:next');
  assert.match(nextRes.text, /Warning: Dynamic server usage/);
  assert.match(nextRes.text, /Compiled successfully/);

  // 3. gh run watch: folds polling spinners, keeps failures/conclusion; gh pr diff & --json stay untouched
  const ghWatch = [
    ...Array.from({ length: 40 }, (_, i) => `Refreshing run status every 3s. Press Ctrl+C to quit. (${i})`),
    'X build-and-test in 1m12s (ID 998877)',
    '  ✓ Checkout',
    '  X Run unit tests — failed',
    'Run failed: https://github.com/org/repo/actions/runs/12345',
  ].join('\n');
  const ghRes = compressMod.compressOutput({ command: 'gh run watch 12345', text: ghWatch, exitCode: 1, options: opts });
  assert.equal(ghRes.changed, true);
  assert.equal(ghRes.reason, 'family:gh');
  assert.match(ghRes.text, /Run unit tests — failed/);
  assert.match(ghRes.text, /actions\/runs\/12345/);

  const ghDiff = 'diff --git a/a.ts b/a.ts\n' + '+line\n'.repeat(80);
  const ghDiffRes = compressMod.compressOutput({ command: 'gh pr diff 42', text: ghDiff, exitCode: 0, options: opts });
  assert.equal(ghDiffRes.changed, false, 'gh pr diff must remain byte-identical');

  // 4. find: losslessly compacts repeated directory prefixes while preserving errors
  const findOut = [
    ...Array.from({ length: 40 }, (_, i) => `/workspace/project/src/components/widgets/item_${i}.tsx`),
    'find: /workspace/project/private: Permission denied',
  ].join('\n');
  const findRes = compressMod.compressOutput({ command: 'find /workspace/project/src -type f', text: findOut, exitCode: 1, options: opts });
  assert.equal(findRes.changed, true);
  assert.equal(findRes.reason, 'family:find');
  assert.match(findRes.text, /item_0\.tsx/);
  assert.match(findRes.text, /item_39\.tsx/);
  assert.match(findRes.text, /Permission denied/);
});

test('WP04: compressOutput returns additive typed status, lossiness, and beforeChars/afterChars metadata', () => {
  const input = 'info step ok\n'.repeat(60) + 'done\n';
  const res = compressMod.compressOutput({ command: 'echo hi', text: input, exitCode: 0, options: opts }) as any;
  assert.equal(res.changed, true);
  assert.equal(res.status, 'compacted');
  assert.equal(res.beforeChars, input.length);
  assert.equal(res.afterChars, res.text.length);
  assert.ok(res.lossiness === 'lossless' || res.lossiness === 'diagnostic-preserving');

  const prot = compressMod.compressOutput({ command: 'git diff', text: 'diff --git a/x b/x\n' + '+a\n'.repeat(100), exitCode: 0, options: opts });
  assert.equal(prot.changed, false);
  assert.equal((compressMod as any).compressionStatusOf(prot), 'protected');
});

test('WP04: compressOutput wires normalizeTerminalText to collapse CR progress frames and backspace spinners end-to-end', () => {
  const crFrames = Array.from({ length: 40 }, (_, i) => `Downloading asset ${i * 2}%`).join('\r') + '\rDownloading asset 100%\n';
  const spinner = '-\x08\\\x08|\x08/\x08'.repeat(30) + 'Build complete\n';
  const input = `Starting...\n${crFrames}${spinner}`;
  const res = compressMod.compressOutput({ command: 'mytool fetch', text: input, exitCode: 0, options: opts });
  assert.equal(res.changed, true, 'compressOutput must collapse CR/backspace progress noise');
  assert.match(res.text, /Downloading asset 100%/);
  assert.match(res.text, /Build complete/);
  assert.doesNotMatch(res.text, /Downloading asset 20%/);
});

test('WP04: failedExit detects bracketed, colonless, status and negative exit codes when exitCode is undefined', () => {
  const failedExit = (compressMod as any).failedExit;
  assert.equal(typeof failedExit, 'function', 'failedExit must be exported for contract tests');
  for (const output of [
    '[Process exited with code 1]',
    'exit code 1',
    'exited with status 1',
    '[Process exited with code -1]',
    'exit code: -2',
  ]) {
    assert.equal(failedExit(undefined, output), true, output);
  }
  // An explicit numeric exit code always wins over output scanning.
  assert.equal(failedExit(0, '[Process exited with code 1]'), false);
  assert.equal(failedExit(3, ''), true);
  // Legacy non-numeric failure markers remain honored when no exit notice exists.
  assert.equal(failedExit(undefined, 'npm error code ELIFECYCLE'), true);
  assert.equal(failedExit(undefined, 'command failed: build'), true);
  assert.equal(failedExit(undefined, 'all good'), false);
});

test('WP04: tree family compacts large listings and preserves error diagnostics', () => {
  const rows = ['tree: /workspace/private: Permission denied'];
  for (let i = 0; i < 200; i++) rows.push(`├── src/module_${String(i).padStart(3, '0')}.ts`);
  rows.push('200 directories, 400 files');
  const text = rows.join('\n');

  const res = compressMod.compressOutput({ command: 'tree -L 4', text, exitCode: 0, options: opts });
  assert.equal(res.changed, true);
  assert.equal(res.reason, 'family:tree');
  assert.match(res.text, /Permission denied/);
  assert.match(res.text, /module_000\.ts/);
  assert.match(res.text, /module_199\.ts/);
  assert.match(res.text, /lines omitted/);
});

test('DEBUG-RED-1: playwright keeps summary-shaped passing lines so family compression is not silently bypassed', () => {
  const lines = [
    'Running 40 tests using 4 workers',
    ...Array.from({ length: 35 }, (_, i) => `  ✓  ${i + 1} [chromium] › e2e/spec_${i}.spec.ts:12:5 › test case ${i} (420ms)`),
    '  ✓ 35 passed (1.2s)',
    '  ✓ 5 passed (0.5s)',
    '40 passed (1.7s)',
  ];
  const res = compressMod.compressOutput({ command: 'playwright test', text: lines.join('\n'), exitCode: 0, options: opts });
  assert.equal(res.changed, true, `playwright family must compress instead of bypassing, got reason=${res.reason}`);
  assert.equal(res.reason, 'family:playwright');
  assert.match(res.text, /✓ 35 passed \(1\.2s\)/);
  assert.match(res.text, /40 passed \(1\.7s\)/);
});

test('DEBUG-RED-3: failedExit stays true when compound output has an earlier non-zero exit notice before a trailing exit 0', () => {
  const failedExit = (compressMod as any).failedExit;
  const compound = 'step 1 failed\nProcess exited with code 1\ncleanup ran\nProcess exited with code 0\n';
  assert.equal(failedExit(undefined, compound), true, 'earlier non-zero exit notice must not be masked by trailing exit 0');
});
