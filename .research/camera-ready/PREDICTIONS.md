# Predictions for the 45 camera-ready runs

Written 2026-12-18 19:18 WIB, before any trial or measured run of the new settings. They are not blind to the 207-run campaign. Five rounds per test, reported as ranges without significance tests. Trial runs are never reported as evidence.

## Why there is an oldest-first arm
KafkaJS 2.2.4 with one broker fetches in rounds. It does not fetch again until every event of the last fetch is done (`fetcher.js`, `workerQueue.js`), so a later step published during a round is not visible until the round ends. The gated arms use one consumer per topic. This removes that wait between steps, but not within one topic. They therefore differ from today's Kafka in two ways: the fetch structure and the order.
- Today's Kafka against oldest-first: effect of the separate consumers and gate.
- Oldest-first against later-first: effect of the order alone.

## F. Scheduling, 60 s database delay, four workers in every arm
Measure: transfers finished inside the delay.
1. Later-first finishes clearly more than oldest-first and today's Kafka.
2. Oldest-first stays much closer to today's Kafka than to REST. If it does not, KafkaJS fetch rounds explain part of the stall, and the paper must say so.
3. Later-first still finishes fewer than REST, because each Kafka step has extra database round trips.
4. One worker per step: no firm prediction. Its slowest step sets the pace, and idle workers cannot help other steps.
If later-first does not finish more than oldest-first, the paper's explanation of the stall is wrong or incomplete and must be corrected.

## G. Provider delay, mean 500 ms, log-normal (sigma 0.5, cap 3 s), no fault, 4 operations/s
1. REST stays faster in every pair.
2. The gap in milliseconds stays near its no-fault size, so the gap in percent shrinks a lot.

## H. Application kill, rebalance timeout 60 s against 10 s
1. The extra wait falls from about 60 s to about 10 s.

## Note added 2026-12-18 19:57 WIB, after six trial runs and before the 45 measured runs
The predictions above are unchanged. Single short trials (1 min warm-up, 5 min measured, not evidence) showed:
- Finished inside the delay: oldest-first 21, later-first 45, one worker per step 37.
- Provider mean 500 ms: median latency 464 ms for REST and 3,630 ms for today's Kafka. This goes against prediction G2. A likely cause is the KafkaJS fetch rounds: each round waits for its provider calls.
- Rebalance timeout 10 s: the consumer rejoined 10.0 s after it started.
- Two trials were censored (later-first and the 10 s restart). Both watched recovery for a much shorter time than the measured runs do. No transfer was lost.
No code, setting or schedule was changed because of the trials.

## Follow-up added 2026-12-19 15:02 WIB, after the 45 runs were analysed and before these 5 runs
Why: prediction G2 was wrong. With a provider mean of 500 ms, the median was 3,658 ms for today's Kafka and 472 ms for REST. KafkaJS fetch rounds are the suspected cause.
Test: Kafka, oldest-first (one consumer per topic, four workers), same provider delays per repetition, rate, duration and images as test G. Five runs in `results-camera-ready-followup-v1`. They are not interleaved with test G, and no REST runs are repeated.
1. If fetch rounds cause most of the gap, the median falls well below today's Kafka (to less than half), and the waits before the steps that do not call the provider fall the most.
2. It stays above REST, because events within the provider topic still wait for a round to end, and each step still waits for the outbox poll.
If the median does not fall clearly, fetch rounds between steps are not the main cause and the paper must not say so.
The setting changes the consumers and the gate together, so it cannot separate those two.
