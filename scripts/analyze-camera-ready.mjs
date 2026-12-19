#!/usr/bin/env node
// Analysis of the 45 camera-ready runs and their 5 follow-up runs, plus two additions to the
// 207-run campaign: Hodges-Lehmann intervals and a check of how the non-qualified runs matter.
// Usage: node scripts/analyze-camera-ready.mjs [root ...]
// Output: .research/camera-ready/campaign-analysis.json, campaign-runs.csv and summary.json
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { quantile } from '../src/experiment/outcomes.js';
import { holm, pairedContrast } from '../src/experiment/analysis.js';

const outDir = '.research/camera-ready';
const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['results-camera-ready-v1', 'results-camera-ready-followup-v1'];
const child = spawnSync(process.execPath, ['scripts/analyze-campaign.mjs', ...roots], { stdio: 'inherit', env: { ...process.env, ANALYSIS_OUT: outDir } });
if (child.status !== 0) process.exit(child.status ?? 1);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const tests = read(path.join(outDir, 'campaign-analysis.json'));
const campaign = read('.research/revision-v2/campaign-analysis.json');
const round = (v, d = 4) => Number(v.toFixed(d));

// Five rounds per setting: median and range, no significance test. Every run is included whatever its
// status, and runs that did not qualify are listed, so a reader can see that they do not stand out.
const range = (runs, f) => { const v = runs.map(f).filter(Number.isFinite); return v.length ? { n: v.length, median: round(quantile(v, 0.5), 3), min: Math.min(...v), max: Math.max(...v) } : null; };
const rejoin = new Map(read(path.join(outDir, 'consumer-rejoin.json')).runs.map((r) => [r.runId, r.rejoinMs]));
const settings = Object.fromEntries([...new Set(tests.runs.map((r) => `${r.cell}|${r.arch}`))].sort().map((key) => {
  const runs = tests.runs.filter((r) => `${r.cell}|${r.arch}` === key);
  return [key, Object.fromEntries(Object.entries({
    runs: runs.length, notQualified: runs.filter((r) => r.status !== 'QUALIFIED').map((r) => ({ runId: r.runId, status: r.status, failedGates: r.failedGates })),
    doneInsideDelay: key.startsWith('F-') ? range(runs, (r) => r.fault?.doneExactInterval) : null,
    medianMs: key.startsWith('G-') ? range(runs, (r) => r.medianMs) : null,
    p95Ms: key.startsWith('G-') ? range(runs, (r) => r.p95Ms) : null,
    stepMedianMs: key.startsWith('G-') ? runs[0].hops.map((h, i) => ({ to: h.to, ...range(runs, (r) => r.hops[i].medianMs) })) : null,
    rejoinMs: key.startsWith('H-') ? range(runs, (r) => rejoin.get(r.runId)) : null,
    clientOutageSeconds: key.startsWith('H-') ? range(runs, (r) => r.fault?.clientOutageSeconds) : null,
    failedRequests: key.startsWith('H-') ? range(runs, (r) => r.fault?.failedRequests) : null,
  }).filter(([, v]) => v !== null))];
}));

// Hodges-Lehmann estimate of the paired difference between Kafka and REST with the exact
// signed-rank interval. Assumes that the paired differences are symmetric around their centre.
function signedRankTail(n) { // P(W <= w) under the null, by counting subsets of ranks
  let counts = [1];
  for (let rank = 1; rank <= n; rank++) { const next = Array(counts.length + rank).fill(0); counts.forEach((c, i) => { next[i] += c; next[i + rank] += c; }); counts = next; }
  let sum = 0; return counts.map((c) => (sum += c) / 2 ** n);
}
function hodgesLehmann(differences) {
  const n = differences.length, walsh = [];
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) walsh.push((differences[i] + differences[j]) / 2);
  walsh.sort((a, b) => a - b);
  const tail = signedRankTail(n);
  let k = 0; while (tail[k] <= 0.025) k++; // the k-th lowest and highest Walsh averages bound the interval
  return { pairs: n, estimate: round(quantile(walsh, 0.5)), interval: k ? [round(walsh[k - 1]), round(walsh[walsh.length - k])] : null, coverage: k ? round(1 - 2 * tail[k - 1]) : null };
}
// Relative to REST where REST is never zero, otherwise the plain difference (the adapter outage has zeros).
const estimate = (pairs) => (pairs.every(([r]) => r > 0)
  ? { unit: '(Kafka - REST) / REST', ...hodgesLehmann(pairs.map(([r, k]) => (k - r) / r)) }
  : { unit: 'Kafka - REST', ...hodgesLehmann(pairs.map(([r, k]) => k - r)) });
const intervals = campaign.primaryContrasts.map((c) => ({ cell: c.cell, metric: c.metric, ...estimate(c.values), signTestP: c.pValue, holmP: c.holmAdjustedPValue }));

// Same five contrasts using only pairs in which both runs QUALIFIED.
const METRIC = { medianMs: (r) => r.medianMs, p95Ms: (r) => r.p95Ms, doneExactInterval: (r) => r.fault?.doneExactInterval };
const strict = campaign.primaryContrasts.map((c) => {
  const of = (arch, rep) => campaign.runs.find((r) => r.cell === c.cell && r.arch === arch && r.rep === rep && r.status === 'QUALIFIED');
  const pairs = [...new Set(campaign.runs.filter((r) => r.cell === c.cell).map((r) => r.rep))].sort((a, b) => a - b)
    .map((rep) => [of('REST', rep), of('Kafka', rep)]).filter(([r, k]) => r && k).map((p) => p.map(METRIC[c.metric]));
  return { cell: c.cell, metric: c.metric, ...estimate(pairs), signTestP: pairedContrast(pairs).pValue };
});
holm(strict.map((c) => c.signTestP)).forEach((p, i) => { strict[i].holmP = p; });
const groups = {};
for (const r of campaign.nonQualified.filter((x) => x.status !== 'FAILED')) {
  const key = `${r.runId.match(/^CAMP-(.+)-[RK]-\d+$/)[1]}|${r.runId.match(/-([RK])-\d+$/)[1] === 'R' ? 'REST' : 'Kafka'}|${r.status}`;
  (groups[key] ??= []).push({ runId: r.runId, failedGates: r.failedGates, pendingAfterDrain: r.pendingAfterDrain });
}

const summary = { note: 'Settings F, G and H: five runs each, median and range. G-PROVIDER500-OLDEST was added after the other 45 runs were analysed.',
  runCount: tests.runCount, statusCounts: tests.statusCounts, safetyFailures: tests.safetyFailures, transfersMeasured: tests.transfersMeasured,
  settings, campaign207: { hodgesLehmann: intervals, qualifiedPairsOnly: strict, nonQualifiedGroups: groups } };
writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 1)}\n`);
for (const [key, s] of Object.entries(settings)) console.log(key, JSON.stringify(s.doneInsideDelay ?? s.medianMs ?? s.clientOutageSeconds));
for (const [a, b] of [['all valid', intervals], ['qualified only', strict]]) for (const c of b) console.log(a, c.cell, c.metric, c.pairs, c.estimate, c.interval, c.coverage, c.signTestP, c.holmP);
