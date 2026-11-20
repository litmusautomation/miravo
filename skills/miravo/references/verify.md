# Verify the plant

The default check set is fixed: validate + lint clean, a ready start with the core-health read required by SKILL.md, exactly one probe command per named protocol (no repeats), and one instant signature-failure injection with observed cause → effect and recovery. Accelerate with `miravo speed <N>` (<= 1000), then restore the user's speed even if a check fails. Keep speed × tick-seconds <= 60 for 1 s substeps. No sleep loops at 1x. Keep observations in the conversation, never saved status output.

## Probe each named protocol once

```bash
miravo probe <mqtt|sparkplug|opcua|modbus|s7> --asset <id> --member <name> \
  [--member <name>] [--samples <n>] [--interval-ms <n>] [--timeout-ms <n>] --json
```

The probe resolves actual endpoints and addresses from authenticated runtime state. No port discovery or pip/npm install is needed. Choose one asset per named protocol; pass several `--member` flags in that single command. Report failures or limits without retrying. Defaults: 2 samples, 1000 ms pull spacing, 15000 ms deadline. A single sample proves presence; constant values are valid. A retained MQTT publication proves delivery of that publication, not current freshness. Never copy engine values into protocol evidence.

The result has `schemaVersion`, `protocol`, optional `endpoint`, `results[]` and `outcome`. Each result carries the address, observations and outcome. Exit codes: 0 verified; 1 usage or unsupported target; 2 transport, deadline or insufficient observations; 3 invalid member or coverage; 4 internal failure. Mixed results use the highest code.

Coverage: Miravo-managed loopback MQTT/Sparkplug brokers, OPC UA with security `none`, Modbus and classic S7 (rack 0, slot 2). External or credentialed brokers, non-loopback endpoints and secured OPC UA return `UNSUPPORTED_PROBE_TARGET`. Report them as unverified; offer application-client verification as a follow-up. A successful probe does not prove historian, SCADA or Litmus Edge integration.

### Sparkplug birth gating

An observed matching NBIRTH/DBIRTH is required for the current session. A late subscriber gets `BIRTH_NOT_OBSERVED`; a constant metric with too few publications gets `INSUFFICIENT_OBSERVATIONS`. `--samples 1` can verify a constant metric when its birth is observed. Death or session reset invalidates aliases. The probe never writes rebirth.

With task authorization, configure the Primary Host and restart if needed **before** probing, reusing the first start's ports. Arrange OFFLINE, subscribe the probe, then send ONLINE while the broker stays up so the probe sees fresh births. Never restart the embedded broker beneath a waiting subscriber. If birth remains unobserved, report that limit rather than adding repeated default probes.

## Check one signature failure

1. Read the model's fault names and effects: `miravo models inspect <model> --json`. Choose the process's signature upset, not an arbitrary changing tag.
2. Read the baseline from `GET /api/assets/<id>` or `/api/state`. Run instant `miravo inject <asset> <fault>` without `--gradual` and observe the expected downstream effect in authoritative state. Reserve gradual drift for explicit user requests.
3. Clear only the test fault you added with `miravo inject <asset> <fault> --clear`, observe recovery, then restore the user's speed. Leave user-requested failures and drifts active; choose a healthy target for checks instead.

`inject` reports duration in simulated seconds. At 1000x a 240 s fault lasts 0.24 wall seconds: choose an accelerated speed that leaves time to observe it, or use a persistent named fault. A `production_effect: stop` fault puts a station in `down_unplanned`; upstream fills then blocks, downstream drains then starves. Check the affected states and counters from the same `run_id`. Declared pipes alone do not simulate propagation.

## Deeper checks: only on request

Offer these as follow-ups rather than adding them to the lean check:

- **Long horizons:** `--run-for 8h` or `7d` pauses exactly at the simulated target, with no real-time sampling loop. Wall time = simulated seconds / speed. Read authoritative state when paused. A watched factory takes no pause target unless requested.
- **Wear:** operating hours accrue only while `lifecycle.running_member` is true. Measure duty from operating hours divided by simulated hours before sizing stages. Maintenance resets wear; terminal faults require clear or Maintain. Inspect lifecycle and fault declarations instead of assuming timing.
- **Determinism:** use disposable homes, identical bundles, seed, tick and speed, with `--fresh --run-for <duration>`. Stop only those disposable runs. Compare values in memory at the same simulated time, excluding paths, wall timestamps, adapter metrics and line `run_id`s. Different speed/tick pairs reproduce only while speed × tick-seconds <= 60.
- **OEE or normal-flow audit:** size buffers for 30–120 s of bottleneck output, other stations 5–15% faster; observe running, blocked and starved states at accelerated speed. Read per-station production counters, never average OEE or merge runs. See [production-lines.md](production-lines.md).
- **Application clients:** take every topic, node and register address from `miravo adapter inspect <protocol> --json`. A protocol probe is not an application integration test. Install fallback libraries only in a local venv when needed.

After requested extra checks, restore the user's speed and leave their factory running. Never promise a later report from a one-shot session.
