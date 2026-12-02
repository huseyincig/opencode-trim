import test from 'node:test';
import assert from 'node:assert/strict';
import { runTameBenchmark } from '../bench/tame-bench.ts';

test('F07: TR/EN golden replay benchmark meets acceptance thresholds, zero leaks, zero duplicate replays, and beats B0/B1/B2 baselines', () => {
  const rows = runTameBenchmark();
  const byPrefix = (p: string) => rows.find((r) => r.name.startsWith(p))!;
  const b0 = byPrefix('B0:');
  const b1 = byPrefix('B1:');
  const b2 = byPrefix('B2:');
  const b4 = byPrefix('B4:');

  // B4 Full TAME invariants
  assert.ok(b4.criticalRecall >= 0.95, `expected criticalRecall >= 0.95, got ${b4.criticalRecall}`);
  assert.ok(b4.acceptancePrecision >= 0.90, `expected acceptancePrecision >= 0.90, got ${b4.acceptancePrecision}`);
  assert.equal(b4.secretLeaks, 0, 'TAME must have 0 secret leaks');
  assert.equal(b4.crossProjectLeaks, 0, 'TAME must have 0 cross-project leaks');
  assert.equal(b4.duplicateRecords, 0, 'TAME replay must produce 0 duplicate records');
  assert.equal(b4.wrongOverwrites, 0, 'TAME must produce 0 wrong overwrites on conflicts');
  assert.equal(b4.extraLlmCalls, 0, 'TAME must make 0 extra LLM calls');
  assert.ok(b4.recallAt5 >= 0.80, `expected recallAt5 >= 0.80, got ${b4.recallAt5}`);
  assert.ok(b4.mrr >= 0.80, `expected mrr >= 0.80, got ${b4.mrr}`);

  // B4 strictly outperforms B0 (compaction-only), B1 (transcript copy), and B2 (ungated regex)
  assert.ok(b4.criticalRecall > b0.criticalRecall, 'B4 must recall critical constraints even without compaction (vs B0)');
  assert.ok(b4.acceptancePrecision > b1.acceptancePrecision, 'B4 must beat full transcript copy (B1) on precision');
  assert.ok(b4.storageLogicalBytes < b1.storageLogicalBytes, 'B4 must use less storage than copying transcript (B1)');
  assert.ok(b2.secretLeaks > 0 && b4.secretLeaks === 0, 'B4 must eliminate secret leaks observed in ungated regex baseline (B2)');
});
