// Decides which waiting event a free worker takes. Used only by the scheduling
// variants. The default mode ('shared') does not use a gate at all.
export const SCHEDULING_MODES = Object.freeze(['shared', 'oldest-first', 'later-first', 'per-step']);
// Higher means closer to the end of the transfer.
const STEP = { 'transfer.received': 1, 'transfer.validated': 2, 'transfer.prepared': 3,
  'provider.completed': 4, 'provider.failed': 4, 'transfer.fulfilled': 5, 'transfer.failed': 5 };
// The last two levels share one pool, so four pools cover the whole workflow.
const poolOf = (topic) => Math.min(STEP[topic], 4);

export class StepGate {
  constructor({ mode, limit }) {
    if (!SCHEDULING_MODES.includes(mode) || mode === 'shared') throw new Error(`No gate for scheduling mode ${mode}.`);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('Worker concurrency must be a positive integer.');
    if (mode === 'per-step' && limit !== 4) throw new Error('per-step scheduling needs exactly four workers.');
    Object.assign(this, { mode, limit, active: 0, busyPools: new Set(), waiting: [], arrivals: 0 });
  }

  async run({ topic, timestamp }, work) {
    if (!STEP[topic]) throw new Error(`Unknown workflow topic ${topic}.`);
    const entry = { topic, timestamp: Number(timestamp), arrival: this.arrivals += 1 };
    await new Promise((resolve) => { this.waiting.push({ ...entry, resolve }); this.admit(); });
    try { return await work(); }
    finally {
      this.active -= 1;
      this.busyPools.delete(poolOf(topic));
      this.admit();
    }
  }

  before(a, b) {
    if (this.mode === 'later-first' && STEP[a.topic] !== STEP[b.topic]) return STEP[b.topic] - STEP[a.topic];
    return a.timestamp - b.timestamp || a.arrival - b.arrival;
  }

  admit() {
    while (this.active < this.limit) {
      const ready = this.mode === 'per-step' ? this.waiting.filter((w) => !this.busyPools.has(poolOf(w.topic))) : this.waiting;
      if (!ready.length) return;
      const next = ready.reduce((best, w) => (this.before(w, best) < 0 ? w : best));
      this.waiting.splice(this.waiting.indexOf(next), 1);
      this.active += 1;
      if (this.mode === 'per-step') this.busyPools.add(poolOf(next.topic));
      next.resolve();
    }
  }
}
