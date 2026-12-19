# Camera-ready tests (50 runs)

These runs were made in December 2026 to answer questions raised about the [replicated campaign](REPLICATED_CAMPAIGN.md). They use a later build, so compare a setting only with the others on this page, not with the 207 runs. The machine, the workload, the gates and the ledger checks are the same.

## Settings

| Block | Cell | Setting | Runs |
|---|---|---|---|
| F | `F-DEFAULT-DATABASE-R4` | Campaign setup, 100 ms added to each database response for 60 s | 5 REST, 5 Kafka |
| F | `F-OLDEST-DATABASE-R4` | Same delay. One consumer per topic, oldest event first | 5 Kafka |
| F | `F-LATER-DATABASE-R4` | Same delay. One consumer per topic, later steps first | 5 Kafka |
| F | `F-PERSTEP-DATABASE-R4` | Same delay. One worker reserved for each step | 5 Kafka |
| G | `G-PROVIDER500-NOFAULT-R4` | Provider delay averaging 500 ms (log-normal, sigma 0.5, at most 3 s) | 5 REST, 5 Kafka |
| G | `G-PROVIDER500-OLDEST-NOFAULT-R4` | Same provider delays. One consumer per topic, oldest event first | 5 Kafka |
| H | `H-REBALANCE60-APPKILL-R4`, `H-REBALANCE10-APPKILL-R4` | Application kill with a rebalance timeout of 60 s or 10 s | 5 Kafka each |

All runs offer 4 operations/s and use four workers. Within each round of F, G and H every setting runs once. The position of each setting rotates between rounds.

The settings are environment variables: `SCHEDULING_MODE` (`shared`, `oldest-first`, `later-first`, `per-step`), `PROVIDER_DELAY_MS`, `PROVIDER_DELAY_SIGMA`, `PROVIDER_DELAY_SEED` and `KAFKA_REBALANCE_TIMEOUT_MS`. The defaults are those of the campaign. The step order is in `src/infrastructure/step-gate.js`.

## Results

Median of five runs, with the range.

| Measure | Setting | Result |
|---|---|---|
| Transfers finished inside the 60 s delay | REST | 73 (72 to 74) |
| | Kafka, later steps first | 45 (45 to 46) |
| | Kafka, one worker per step | 34 (34 to 37) |
| | Kafka, oldest first | 20 (18 to 21) |
| | Kafka, campaign setup | 16 (14 to 19) |
| Median latency with the slow provider | REST | 472 ms (461 to 494) |
| | Kafka, oldest first | 1,323 ms (1,235 to 1,397) |
| | Kafka, campaign setup | 3,658 ms (3,350 to 4,046.5) |
| Time that clients saw failed requests after the kill | Rebalance timeout 60 s | 91.5 s (all runs) |
| | Rebalance timeout 10 s | 41.5 s (41.5 to 41.8) |

47 runs qualified, 2 were censored and 1 was invalid. There was no failed, duplicate or stuck transfer and no ledger violation. The table includes all runs.

- **Censored** (`F-OLDEST-DATABASE-R4-K-01`, `F-DEFAULT-DATABASE-R4-K-04`): the recovery criterion was not met before observation ended. Every transfer finished.
- **Invalid** (`H-REBALANCE60-APPKILL-R4-K-04`): the one-time Toxiproxy setup container was visible in one sample during the restart, which fails the container check.

## Predictions

`.research/camera-ready/PREDICTIONS.md` was written before the runs. One prediction was wrong: the gap with the slow provider was expected to stay near its usual size in milliseconds, and it grew to about 3 s.

KafkaJS 2.2.4 was the suspect. With one broker it fetches again only when every event of the last fetch is finished, so an event for the next step waits for the slowest provider call of the round. The five `G-PROVIDER500-OLDEST` runs tested this. **They were added after the other 45 runs had been analysed**, and were not interleaved with them. Their prediction was written first, and it held.

Giving each topic its own consumer also brings in the shared worker gate, so these runs cannot separate the two changes.

## Recompute

```sh
npm ci
node scripts/analyze-camera-ready.mjs public-evidence/results-camera-ready-v1 public-evidence/results-camera-ready-followup-v1
```

This writes three files to `.research/camera-ready/`: `summary.json` (the numbers above), `campaign-analysis.json` and `campaign-runs.csv` (every run). The time each consumer took to rejoin comes from container logs, which are not published. It is in `consumer-rejoin.json`.

`summary.json` also has two additions for the 207-run campaign:

- Hodges-Lehmann estimates with exact signed-rank intervals for the five main contrasts. With ten pairs the coverage is 95.1%. They assume symmetric paired differences.
- The same contrasts using only pairs in which both runs qualified, and the list of the 15 censored or invalid runs.

## Run them yourself

```sh
node scripts/campaign.mjs freeze results-my-tests --camera-ready
node scripts/campaign.mjs run results-my-tests
```

This runs the 45 scheduled tests in about 10 hours. The requirements are in the campaign guide. The five follow-up runs had a hand-written schedule, which is in their evidence root.
