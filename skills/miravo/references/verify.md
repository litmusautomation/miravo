# Verify the plant

Match the check to the claim. A request for a status report needs a fresh read. A new plant needs structural and behavioral checks. An integration needs a read at the destination. Keep observations in memory and return only the measurements needed to support the answer.

## Check the runtime

Read `miravo status --json` through a selector. For example, with jq:

```bash
miravo status --json | jq -e 'select(.metrics.core != null) | {factory: .state.factoryName, core: .metrics.core, lines: [.state.lines[] | {line, stations, buffers}]}'
```

Check for a CLI error before interpreting missing fields. Recheck once time advances, or at the requested pause target. Confirm the loaded asset IDs, healthy core and expected operating mode. Low output during initial fill, a break or a recipe change has a different cause from a fault.

On a new or changed plant, inspect `GET /api/bootstrap` at the returned admin URL. In `runtime.templates[]`, account for each `assetIds` entry via `connections`, a station of a multi-station `runtime.state.lines[]` flow, or a deliberate standalone role. Connections have `from`, `to` and `kind`. A `bound` edge carries an input. A `declared` pipe is a drawing. Verify a physical coupling by changing the upstream cause and measuring the downstream response. A visible pipe alone proves nothing about movement.

## Probe the requested protocols

Start with `miravo adapter inspect <protocol> --json`. Pick an actual `asset` and `member` from the **same row**. Runtime IDs can include a template prefix even when a command accepts a shorter ID. Confirm coverage for all requested assets. A representative sample proves only the route and members you read.

```bash
miravo probe <mqtt|sparkplug|opcua|modbus|s7> --asset <id> --member <name> \
  [--member <name>] [--samples <n>] [--interval-ms <n>] [--timeout-ms <n>] --json
```

One command can sample multiple members of one asset. Defaults are two samples, 1000 ms pull spacing and a 15000 ms wall deadline. Inspect the overall `outcome` and each `results[]` address, observations and outcome. Report an unverified route if it fails. Retry only after correcting the cause. For a request covering multiple assets, test the required set.

- A pull read can legitimately be constant. For a change-only publication, one retained sample proves presence. To establish freshness, subscribe before the expected change and observe a new event. Record units, quality, source time when provided and receive time. Simulation clocks can run ahead of wall time.
- If the target is external, credentialed, non-loopback or uses secured OPC UA, the managed probe may return `UNSUPPORTED_PROBE_TARGET`. Keep the configuration intact. Use the authorized application client. See [probe errors](troubleshooting.md#protocol-probes).
- A successful probe proves transport to the probe. To verify an integration, match the signal at the [consumer](integrations.md#verify-at-the-destination). Check identity, value, scale and timing. Report which side is still unverified.

### Sparkplug birth gating

An observed matching NBIRTH/DBIRTH is required for the current session. A late subscriber gets `BIRTH_NOT_OBSERVED`. A constant metric with too few publications gets `INSUFFICIENT_OBSERVATIONS`. A single sample can suffice when its birth was observed. Death or session reset invalidates aliases.

On a disposable Primary Host setup, arrange OFFLINE, subscribe, then send ONLINE while the broker stays up. Never restart an embedded broker beneath the subscriber. Do not change a shared host's state to make a probe pass.

## Check one signature failure

1. Pick a healthy asset, inspect its actual model and declared faults and record pre-existing faults. Predict the direction, units and lag at a different point in the process. Establish normal output before intervention.
2. On a disposable plant or for a requested intervention, inject the named cause alone. Read the fault and the affected signal after subsequent ticks. Observe through the buffer, material travel or thermal delay. Use a bounded observation period based on the model. Report a missing or contradictory effect.
3. For a temporary test, clear only your own still-active fault. Verify that service and production resume. Restore any temporary speed change on all exit paths. Leave the user's demonstration running at their speed. If no intervention is authorized, compare existing observations and label causal claims as hypotheses.

### Press jam

For Smart Factory on a fresh run, follow `machining` in `.state.lines[]`. Wait for the packer to produce and the press to run. Record the press and packer good counts, buffer levels and station `production.run_id` values from `.state.assets[]`. If the line is off shift or another fault is present, explain it first.

```bash
miravo inject smart-factory-press-001 valve_stuck --json
```

Confirm the press reaches `down_unplanned` with `production.stop_reason` equal to `valve_stuck`. Check whether the buffer after `smart-factory-wash-001` rises while the press count stays flat. Downstream work may finish before the next station starves. Report only observed transitions. For a test you own or a requested repair, use `miravo inject smart-factory-press-001 valve_stuck --clear` if still active. Confirm press output advances, then check packing in the same run. A clear acknowledgement alone does not prove recovery.

## Realism and longer runs

- **Material** — Compare changes over the same interval. Starting stock plus arrivals must equal closing stock, good departures, scrap and documented losses. Include buffers and in-process parts. Avoid double counting intermediate handoffs. Convert batch sizes and units before comparing.
- **Utilities** — Integrate power in kW over simulated hours before comparing with kWh. Compare main and branch meters over the same interval, explain residual loads, losses and stored energy, and check the idle baseline. For tanks, integrate net flow and compare with measured volume change. Do not assume an unexplained residual is a loss.
- **Continuity** — Check run IDs, resets, warm-up, gaps and stale observations before subtracting counters or reporting [OEE](run-and-observe.md#oee-from-published-signals). Distinguish latest serial history from an exhaustive event log.
- **Time** — On an isolated check use `--run-for 8h` or another simulated duration. Confirm the paused state and target in metrics. Estimate elapsed time from observed progress. Speed up to 1000× is requested speed, not a throughput guarantee. Keep tick seconds × speed at most 60 for substeps up to one second. Allow time to observe an effect before it expires. Use normal speed for external timing and dashboard tests.
- **Repeatability** — Use separate disposable homes with identical bundles, seed, tick, speed and stop target. Compare physical values at the same simulated time. Exclude runtime IDs, wall timestamps and adapter metrics. A final snapshot alone cannot identify the first failure. Capture transitions throughout when order matters.
