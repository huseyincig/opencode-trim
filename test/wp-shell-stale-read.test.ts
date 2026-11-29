import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions } from '../src/config.ts';
import { pruneContext, extractShellWritePaths } from '../src/prune.ts';

function readPair(i: number, filePath: string, text: string) {
  return [
    {
      id: `mc-r-${i}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: `cr-${i}`, name: 'read', input: { filePath } }],
    },
    {
      id: `mr-r-${i}`,
      role: 'tool',
      content: [{ type: 'tool-result', id: `cr-${i}`, name: 'read', result: { type: 'text', value: text } }],
    },
  ];
}

function shellPair(i: number, command: string, output: string, opts: { exitCode?: number; isError?: boolean; cwd?: string } = {}) {
  const input: any = { command, ...(opts.cwd ? { cwd: opts.cwd } : {}) };
  return [
    {
      id: `mc-s-${i}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: `cs-${i}`, name: 'shell', input }],
    },
    {
      id: `mr-s-${i}`,
      role: 'tool',
      content: [{
        type: 'tool-result',
        id: `cs-${i}`,
        name: 'shell',
        ...(opts.isError ? { isError: true } : {}),
        result: {
          type: 'text',
          value: output,
          ...(typeof opts.exitCode === 'number' ? { metadata: { exitCode: opts.exitCode } } : {}),
        },
      }],
    },
  ];
}

function tailMsgs(n = 6) {
  return Array.from({ length: n }, (_, i) => ({
    id: `tail-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: [{ type: 'text', text: `continue step ${i}` }],
  }));
}

test('extractShellWritePaths extracts canonical targets from mutating formatters, git restore/checkout, sed -i, mv/rm, and redirects', () => {
  assert.deepEqual(
    extractShellWritePaths('npx prettier --write src/a.ts src/b.ts', '/proj'),
    ['/proj/src/a.ts', '/proj/src/b.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('eslint --fix --config eslint.config.js src/app.ts', '/proj'),
    ['/proj/src/app.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('biome check --write src/x.ts', '/proj'),
    ['/proj/src/x.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('git checkout -- src/reverted.ts', '/proj'),
    ['/proj/src/reverted.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('git restore src/restored.ts', '/proj'),
    ['/proj/src/restored.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths("sed -i 's/foo/bar/g' src/edited.ts", '/proj'),
    ['/proj/src/edited.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('mv src/old.ts src/new.ts', '/proj'),
    ['/proj/src/old.ts', '/proj/src/new.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('cd packages/web && prettier --write src/index.ts', '/proj'),
    ['/proj/packages/web/src/index.ts'],
  );
  assert.deepEqual(
    extractShellWritePaths('printf "hello" > src/generated.ts', '/proj'),
    ['/proj/src/generated.ts'],
  );

  // Read-only / check-only / staged-only / glob / /dev/null must fail closed to empty!
  assert.deepEqual(extractShellWritePaths('prettier --check src/a.ts', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('eslint src/a.ts', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('git checkout main', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('git restore --staged src/a.ts', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('git rm --cached src/a.ts', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('sed "s/a/b/" src/a.ts', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('echo ok > /dev/null 2>&1', '/proj'), []);
  assert.deepEqual(extractShellWritePaths('prettier --write src/*.ts', '/proj'), []);
});

test('mutating shell success invalidates earlier read of the same file while preserving unrelated reads and failing shell runs', () => {
  const opts = parseOptions({
    maxTokens: '400k',
    protectRecentMessages: 4,
    protectRecentTokens: 1024,
    keepRecentToolResults: 1,
    pruneAfterToolChars: 500_000, // high so ONLY supersession/stale-read triggers pruning
    supersessionMinChars: 500,
    pruneMinResultChars: 400,
    prunePreviewLines: 0,
  });

  const targetBody = '// old unformatted version\n' + 'const x = 1;\n'.repeat(120); // ~1,580 chars
  const untouchedBody = '// untouched file\n' + 'const y = 2;\n'.repeat(120);
  const failedBody = '// failed-shell target\n' + 'const z = 3;\n'.repeat(120);

  const msgs: any[] = [
    ...readPair(0, '/proj/src/formatted.ts', targetBody),
    ...readPair(1, '/proj/src/untouched.ts', untouchedBody),
    ...readPair(2, '/proj/src/failed.ts', failedBody),
    // Successful formatter mutates src/formatted.ts -> invalidates read #0
    ...shellPair(3, 'npx prettier --write src/formatted.ts', 'src/formatted.ts 42ms', { exitCode: 0 }),
    // Failed formatter on src/failed.ts -> must NOT invalidate read #2!
    ...shellPair(4, 'npx prettier --write src/failed.ts', 'SyntaxError: unexpected token\nProcess exited with code 2', { exitCode: 2, isError: true }),
    // Recent kept read (large enough to fill the 1024-token tail so earlier reads are eligible)
    ...readPair(5, '/proj/src/recent.ts', 'const recent = true;\n'.repeat(250)),
    ...tailMsgs(4),
  ];

  const res = pruneContext(
    { sessionID: 's-sh-stale', messages: msgs },
    opts,
    {
      directory: '/proj',
      allowNewDrops: true,
      plannedDrops: new Set(),
      pressure: { ratio: 0.2, usableTokens: 16_000 },
    },
  );

  assert.equal(res.pruned, 1, `only formatted.ts stale read should be pruned, got ${res.pruned}`);
  const r0 = String(msgs.find((m) => m.id === 'mr-r-0')?.content?.[0]?.result?.value ?? '');
  const r1 = String(msgs.find((m) => m.id === 'mr-r-1')?.content?.[0]?.result?.value ?? '');
  const r2 = String(msgs.find((m) => m.id === 'mr-r-2')?.content?.[0]?.result?.value ?? '');
  assert.ok(r0.includes('[opencode-trim:'), 'read of shell-formatted file must be pruned as stale');
  assert.equal(r1, untouchedBody, 'unrelated read must remain intact');
  assert.equal(r2, failedBody, 'read of file touched only by a failed shell command must remain intact');
});
