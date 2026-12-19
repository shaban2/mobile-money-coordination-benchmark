#!/usr/bin/env node
// Read how long the Kafka consumer took to rejoin its group after each application kill.
// The container logs stay in the private archive, so this writes a small table that is published instead.
// Usage: node scripts/extract-rejoin-times.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';

const root = 'results-camera-ready-v1';
const runs = readdirSync(root).filter((d) => /^CAMP-H-.*-K-\d+$/.test(d)).sort().map((runId) => {
  const injected = JSON.parse(readFileSync(path.join(root, runId, 'fault-evidence.json'), 'utf8')).injectedAt;
  const joins = gunzipSync(readFileSync(path.join(root, runId, 'compose.log.gz'))).toString('utf8').split('\n')
    .filter((l) => l.includes('joined the group'))
    .map((l) => ({ at: l.match(/"timestamp":"([^"]+)"/)[1], durationMs: Number(l.match(/"duration":(\d+)/)[1]) }));
  const after = joins.filter((j) => Date.parse(j.at) > Date.parse(injected));
  if (after.length !== 1) throw new Error(`${runId}: expected one rejoin after the kill, found ${after.length}.`);
  return { runId, rebalanceTimeoutMs: Number(runId.match(/REBALANCE(\d+)/)[1]) * 1000, killedAt: injected, rejoinedAt: after[0].at, rejoinMs: after[0].durationMs };
});
writeFileSync('.research/camera-ready/consumer-rejoin.json', `${JSON.stringify({ source: 'KafkaJS "Consumer has joined the group" log line', runs }, null, 1)}\n`);
console.log(runs.map((r) => `${r.runId} ${r.rejoinMs}`).join('\n'));
