# Published-signal OEE

```bash
miravo start --template smart-factory
MIRAVO_ADMIN_PASSWORD='<current-password>' bun examples/oee-reference/index.ts http://127.0.0.1:8080  # omit the password with --no-auth
bun examples/oee-reference/fault-scenario.ts
```

The reader uses Basic authentication and `/api/state` station `production` members only. The formula's source of truth is `packages/shared/src/production-oee.ts`, re-exported by `formula.ts`. Availability = running/scheduled; performance = (good+scrap)×ideal/running; quality = good/(good+scrap); OEE = product. Zero denominators give zero. Ratios are not clipped. Compare only within one `run_id`; UInt32 counts wrap, so window calculations must account for rollover.

The deterministic three-station scenario uses seed 17, ten-second cycles, capacity-two buffers initially holding one part each. Stop station b at t=20, clear at t=50. At t=50: a blocked, b down_unplanned, c starved. At t=7200 the baseline sink has 720 good parts; the fault run has 717, zero scrap, 7170 running seconds and 30 starved seconds. Availability/OEE = 7170/7200 = 0.9958333333333333, performance = quality = 1. The three-part deficit includes the downstream ten-second cycle after b restarts. The core regression test asserts these exact values with this same formula.

The flagship washer is a transfer conveyor and its test station is an inspection conveyor (pass/fail through scrap), not dedicated washing or metrology physics. Production cycles are separate from waveform-based machine physics.
