import test from 'node:test';
import assert from 'node:assert/strict';
import { StepGate } from '../src/infrastructure/step-gate.js';
import { KafkaEventBus } from '../src/infrastructure/kafka-event-bus.js';
import { variableDelayMs } from '../src/providers/provider-simulator.js';
import { buildCameraReady, buildCameraReadyPilot, environmentFor } from '../src/experiment/campaign.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function startOrder(mode, limit, events) {
  const gate = new StepGate({ mode, limit }), started = [], finish = [];
  let active = 0, peak = 0;
  const all = events.map(([name, topic, timestamp]) => gate.run({ topic, timestamp }, async () => {
    started.push(name); active += 1; peak = Math.max(peak, active);
    await new Promise((resolve) => finish.push(resolve)); active -= 1;
  }));
  await tick();
  while (finish.length) { finish.shift()(); await tick(); }
  await Promise.all(all);
  return { started, peak };
}
const mixed = [['busy', 'transfer.received', 0], ['new', 'transfer.received', 1], ['ledgerLate', 'provider.completed', 9],
  ['prepare', 'transfer.validated', 3], ['ledgerEarly', 'provider.completed', 5]];

test('later-first takes the step closest to the end, then the older event', async () => {
  assert.deepEqual((await startOrder('later-first', 1, mixed)).started, ['busy', 'ledgerEarly', 'ledgerLate', 'prepare', 'new']);
});
test('oldest-first ignores the step', async () => {
  assert.deepEqual((await startOrder('oldest-first', 1, mixed)).started, ['busy', 'new', 'prepare', 'ledgerEarly', 'ledgerLate']);
});
test('every mode keeps four workers, and per-step never runs one step twice', async () => {
  const many = Array.from({ length: 40 }, (_, i) => [String(i), ['transfer.received', 'transfer.validated', 'transfer.prepared', 'provider.completed'][i % 4], i]);
  for (const mode of ['oldest-first', 'later-first', 'per-step']) assert.equal((await startOrder(mode, 4, many)).peak, 4, mode);
  const oneStep = many.map(([name, , t]) => [name, 'transfer.received', t]);
  assert.equal((await startOrder('per-step', 4, oneStep)).peak, 1);
  assert.throws(() => new StepGate({ mode: 'per-step', limit: 8 }));
});
test('a failed event gives its worker back', async () => {
  const gate = new StepGate({ mode: 'later-first', limit: 1 });
  await assert.rejects(gate.run({ topic: 'transfer.received', timestamp: 1 }, async () => { throw new Error('x'); }));
  assert.equal(await gate.run({ topic: 'transfer.received', timestamp: 2 }, async () => 'ok'), 'ok');
});

function fakeKafka(created) {
  return class { admin() { return { connect() {}, createTopics() {}, disconnect() {} }; }
    producer() { return { connect() {}, disconnect() {} }; }
    consumer(options) { const c = { options, topics: [], connect() {}, disconnect() {}, subscribe({ topic }) { c.topics.push(topic); }, run(r) { c.run = r; } }; created.push(c); return c; } };
}
test('the default keeps one consumer group and the gated modes use one per topic', async () => {
  for (const [schedulingMode, count] of [['shared', 1], ['later-first', 2]]) {
    const created = [], bus = new KafkaEventBus({ namespace: 'n', schedulingMode, kafkaFactory: fakeKafka(created) });
    bus.subscribe('transfer.received', () => {}); bus.subscribe('transfer.validated', () => {});
    await bus.start();
    assert.equal(created.length, count);
    assert.equal(new Set(created.map((c) => c.options.groupId)).size, count);
    assert.equal(created[0].options.rebalanceTimeout, 60_000);
    assert.equal(created.flatMap((c) => c.topics).length, 2);
  }
});

test('provider delay is the same for both designs, varies, and averages near 500 ms', () => {
  const delay = (reference, seed = 's') => variableDelayMs({ meanMs: 500, sigma: .5, seed, clientReference: reference });
  assert.equal(delay('RUN-rest-x-measurement-12'), delay('RUN-kafka-y-measurement-12'));
  assert.notEqual(delay('RUN-a-measurement-12'), delay('RUN-a-measurement-12', 'other'));
  const all = Array.from({ length: 5000 }, (_, i) => delay(`RUN-a-measurement-${i}`));
  const mean = all.reduce((a, b) => a + b) / all.length;
  assert.ok(mean > 480 && mean < 520, String(mean));
  assert.ok(Math.max(...all) <= 3000 && Math.min(...all) > 0);
});

test('45 runs, rounds share a workload, and each scheduling arm takes each position once', () => {
  const { runs } = buildCameraReady({ seed: 't' });
  assert.deepEqual(['F', 'G', 'H'].map((b) => runs.filter((r) => r.studyBlock === b).length), [25, 10, 10]);
  assert.equal(new Set(runs.map((r) => r.runId)).size, 45);
  const positions = {};
  for (const block of new Set(runs.map((r) => r.executionBlock))) {
    const round = runs.filter((r) => r.executionBlock === block);
    assert.equal(new Set(round.map((r) => r.randomSeed)).size, 1);
    assert.equal(round.at(-1).sequence - round[0].sequence, round.length - 1);
    if (round[0].studyBlock === 'F') round.forEach((r, i) => (positions[r.cell + r.conditionId] ??= new Set()).add(i));
  }
  assert.ok(Object.values(positions).length === 5 && Object.values(positions).every((p) => p.size === 5));
  assert.ok(runs.every((r) => r.variant.workerConcurrency === 4));
  assert.equal(environmentFor(runs.find((r) => r.cell.startsWith('F-LATER'))).SCHEDULING_MODE, 'later-first');
  assert.equal(environmentFor(runs.find((r) => r.cell.startsWith('H-REBALANCE10'))).KAFKA_REBALANCE_TIMEOUT_MS, '10000');
  assert.equal(buildCameraReadyPilot({ seed: 't' }).runs.length, 6);
});
