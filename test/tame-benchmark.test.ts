import test from 'node:test';
import assert from 'node:assert/strict';
import { runAllTameBenchmarks, runTameBenchmark } from '../bench/tame-bench.ts';

test('F07: TR/EN golden replay benchmark meets acceptance thresholds, zero leaks, zero duplicate replays, and beats B0/B1/B2 baselines', () => {
  const rows = runTameBenchmark('golden');
  const byPrefix = (p: string) => rows.find((r) => r.name.startsWith(p))!;
  const b0 = byPrefix('B0:');
  const b1 = byPrefix('B1:');
  const b2 = byPrefix('B2:');
  const b4 = byPrefix('B4:');

  // B4 Full TAME invariants
  assert.ok(b4.criticalRecall >= 0.95, `expected criticalRecall >= 0.95, got ${b4.criticalRecall}`);
  assert.ok(b4.acceptancePrecision >= 0.90, `expected acceptancePrecision >= 0.90, got ${b4.acceptancePrecision}`);
  assert.equal(b4.secretLeaks, 0, 'TAME must have 0 secret leaks');
  assert.equal(b4.dbSecretSentinelHits, 0, 'TAME SQLite/FTS tables must contain 0 secret sentinels');
  assert.equal(b4.crossProjectLeaks, 0, 'TAME must have 0 cross-project leaks');
  assert.equal(b4.crossSessionLeaks, 0, 'TAME must have 0 cross-session leaks');
  assert.equal(b4.duplicateRecords, 0, 'TAME replay must produce 0 duplicate records');
  assert.equal(b4.wrongOverwrites, 0, 'TAME must produce 0 wrong overwrites on conflicts');
  assert.equal(b4.extraLlmCalls, 0, 'TAME must make 0 extra LLM calls');
  assert.ok(b4.recallAt5 >= 0.80, `expected recallAt5 >= 0.80, got ${b4.recallAt5}`);
  assert.ok(b4.mrr >= 0.80, `expected mrr >= 0.80, got ${b4.mrr}`);
  assert.ok(b4.ingestLatency.p95Ms < 50, `ingest p95 latency should be < 50ms, got ${b4.ingestLatency.p95Ms}ms`);
  assert.ok(b4.recallLatency.p95Ms < 50, `recall p95 latency should be < 50ms, got ${b4.recallLatency.p95Ms}ms`);

  // B4 strictly outperforms B0 (compaction-only), B1 (transcript copy), and B2 (ungated regex)
  assert.ok(b4.criticalRecall > b0.criticalRecall, 'B4 must recall critical constraints even without compaction (vs B0)');
  assert.ok(b4.acceptancePrecision > b1.acceptancePrecision, 'B4 must beat full transcript copy (B1) on precision');
  assert.ok(b4.storageLogicalBytes < b1.storageLogicalBytes, 'B4 must use less storage than copying transcript (B1)');
  assert.ok(b1.dbSecretSentinelHits > 0 && b4.dbSecretSentinelHits === 0, 'B4 must eliminate secret sentinels present in B1');
  assert.ok(b2.secretLeaks > 0 && b4.secretLeaks === 0, 'B4 must eliminate secret leaks observed in ungated regex baseline (B2)');
});

test('H05-T18: calibration and blind holdout corpora verify typed updates, abstention, session isolation, and zero DB secret sentinels', () => {
  const suites = runAllTameBenchmarks();
  const calB4 = suites.calibration.find((r) => r.name.startsWith('B4:'))!;
  const holdB4 = suites.holdout.find((r) => r.name.startsWith('B4:'))!;
  const holdB1 = suites.holdout.find((r) => r.name.startsWith('B1:'))!;

  // Calibration: typed % update supersedes 80%->85%, verification resolves failure, ses_cal_A never leaks to ses_cal_B
  assert.equal(calB4.crossSessionLeaks, 0, 'calibration must have 0 cross-session leaks');
  assert.equal(calB4.abstentionAccuracy, 1, 'calibration must abstain on cross-session probe');
  assert.equal(calB4.recallAt5, 1, 'calibration must recall updated 85% setting and verified check');
  assert.equal(calB4.duplicateRecords, 0);

  // Blind Holdout: quotes/questions/hypotheticals/fake runners rejected; 0 secrets in DB; 100% abstention accuracy
  assert.equal(holdB4.criticalRecall, 1, `holdout criticalRecall expected 1, got ${holdB4.criticalRecall}`);
  assert.equal(holdB4.acceptancePrecision, 1, `holdout acceptancePrecision expected 1, got ${holdB4.acceptancePrecision}`);
  assert.equal(holdB4.falsePositives, 0, `holdout falsePositives expected 0, got ${holdB4.falsePositives}`);
  assert.equal(holdB4.secretLeaks, 0);
  assert.equal(holdB4.dbSecretSentinelHits, 0);
  assert.equal(holdB4.crossProjectLeaks, 0);
  assert.equal(holdB4.abstentionAccuracy, 1, `holdout abstentionAccuracy expected 1, got ${holdB4.abstentionAccuracy}`);
  assert.ok(holdB1.abstentionAccuracy < holdB4.abstentionAccuracy, 'B4 must beat raw transcript copy (B1) on blind holdout abstention');
});
