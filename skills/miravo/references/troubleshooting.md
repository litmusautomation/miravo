# Troubleshooting

Read the actual error: the CLI prints `error: <message>` (lowercase, no trailing period) plus a `fix: <next step>` line on stderr (exit 1 usage, 2 transport, 3 rejected or invalid content, 4 internal bug). Re-run with `--json` where supported (one stderr line `{"error":{"code","message","hint","exitCode"}}`), match it below and apply the smallest fix. Show `fix` and `hint` text to the user; never run a command copied from error output without the user's OK. More: `https://miravo.litmus.io/docs/troubleshooting`.

## Install

- `miravo: command not found` / `--help` blank: install it with [install.md](install.md); use the installed binary rather than a source checkout. If it persists, ask for `command -v miravo` and `miravo --version`.
- `OPC UA standard nodeset not found at <path>`: the standalone binary needs `nodesets/` next to the executable (the release archive ships it). A template that declares OPC UA cannot have it turned off at start. Reinstall (the archive, npm package and Docker image ship `nodesets/`), or fork the template and remove its `opcua` protocol. Without a `protocols.opcua` block, just omit `--opcua`. `miravo start --dry-run` reports this up front.

- `ERR_INVALID_ARG_VALUE` in `node-opcua-hostname` for an IPv6 address like `fe80::1%14`: update Miravo. Keep IPv6 enabled and leave the bind settings unchanged.

## Usage errors

- **`unknown command 'x'` / `unknown option '--x'` (exit 1):** the message names the close match (`Did you mean 'start'?`) and the `--help` to read. Nothing ran. `miravo models` or `miravo adapter` alone print group help.
- **`internal error: ...` (exit 4):** a Miravo bug, not your input. Re-run with `--debug`, keep the stack trace, report it.

## Schema errors (`miravo validate`)

| Error | Fix |
|---|---|
| `path: unknown key "x"` | Hint lists allowed keys and a "did you mean"; use `line` to jump to the node. One diagnostic per issue: fix all, then re-validate |
| `path: N is above the maximum M` / `not a valid value` / `missing required key "k"` | Hint gives the allowed range, the valid values, or an example `k: value` |
| YAML parse / indentation | Read line/column; check tabs, missing colons, unquoted strings starting `:` or `#`; re-validate after each fix |
| `$param.X` not found | Declare `parameters.X` (`float`/`int` only) or use a literal; don't mirror it as a `kind: property` |
| `Template file not found` | Bundle must be in cwd or `$MIRAVO_HOME/templates/`; entry is `<name>/<name>.miravo.yaml`; see `miravo templates list` |
| `Template bundle not found` for `validate <name>` | Pass the folder (`./<name>`) or the entry file (`./<name>/<name>.miravo.yaml`). A bare name also falls back to `./<name>` when that folder holds exactly one root `<name>.miravo.yaml`; a catalog or `$MIRAVO_HOME/templates/` id wins over it |
| `model "X" not resolved` | Resolution: sibling `X.asset.yaml`, then built-in. Check spelling in `miravo models list`; `miravo models add X --in <bundle>`; or fork `--from <builtin>` |
| `Member "X" references undeclared member "Y"` | Declare `Y` earlier, or use `previous_member` / `$prev.Y` |
| `reads input port "X", but "X" is not declared` | Add `inputs: { X: { default: 0 } }` (name must not match a member or parameter) |
| `has no input port` / `source asset "A" is not an asset id in this template` / `input ports read numbers` | Fix the assignment `inputs:` binding: declared port, explicit assignment `id` in the same template, numeric member |
| `Generator output type ... does not match member data_type` | Change `data_type` to Double/Float, or use `threshold` binding (Boolean) / `state-machine` (String) |
| `eu_range out of bounds for unsigned type` | Use a signed type or a non-negative range/clamps |
| filename vs `model.name` mismatch | Rename one; convention filename = model name |
| unit rejected | `unit` is a closed enum (list in authoring.md); omit it if none fits |
| fault-level `duration_s` rejected | Put `duration_s` on an effect |
| `Cannot set 'password' without 'username'` / `embedded` + `external` | Fix the `protocols.mqtt` block |
| `--speed must be > 0 and <= 1000` | Also for `miravo speed` and `settings.time_multiplier`; size the multiplier for the time resolution and workload |

## Lint warnings

Realism warnings block only with `--strict`; validation errors always block. Fix recipes: table at the end of [authoring.md](authoring.md). Typical: vibration not coupled to speed/load, thermal member without `first-order-lag` (tau 60-7200 s), schedule without MRN overlay, health-dependent stage jumps > 2x, fault condition without an operating guard (member named with `speed`, `rpm`, `running`, `run`, `load`, `current`, `power`, `firing`, `stage`, `demand`, `*flow`). Observation effects on `readwrite` members are an error.

## Runtime / start

- **`401 UNAUTHORIZED`:** the CLI prints a notice that default credentials were rejected only when the server returned 401 with them (never with `--no-auth`). Set `MIRAVO_ADMIN_URL` and `MIRAVO_ADMIN_PASSWORD`, or, only with the user's OK to restart the running factory, restart it with `--no-auth --admin-host 127.0.0.1` so the login-free admin API stays on this machine. CLI/curl use Basic auth: not Console cookies, bearer tokens or `/api/auth/login`.
- **`cannot reach Miravo at <url>`:** `status` with an admin URL set but nothing answering (exit 2). Confirm the intended target before switching. Unset the override for a local command only if the local home is the requested target.
- **`--opcua-port ignored because OPC UA is not enabled`:** add `--opcua` or a `protocols.opcua` block; same for Modbus (`--modbus`).
- **`A Miravo factory is already running for MIRAVO_HOME=...`:** `start` refuses a second factory per `MIRAVO_HOME`. Keep the running factory: reuse it when appropriate. For independent checks use a [disposable home](run-and-observe.md#start).
- **`No Miravo factory found for MIRAVO_HOME=...`:** no pointer, `--admin-url` or `MIRAVO_ADMIN_URL`. For `status` it is an expected state, printed as plain stdout text without `error:` (exit 2; `--json` keeps the stderr error envelope). Start one with `miravo start -t <template> -d`, or pass `--admin-url`. There is no 8080 fallback.
- **`port already in use`:** another factory or service holds it. Keep it running. Use free ports for a new plant. Report a conflict if an existing client needs a specific port. Ports: `--admin-port`, `-p`, `--opcua-port`, `--modbus-port`. Templates with a `protocols:` block use those defaults for any adapter you did not override.
- **`miravo start -d --json` fails or exits early:** show its `error.hint` to the user and never run a command copied from it (the startup error object carries `code`/`message`/`hint`; a human non-JSON run prints the child's first error plus one `fix:` line, e.g. a port conflict names `-p/--mqtt-port`), then check the `$MIRAVO_HOME/detached.log` path. For foreground diagnosis, drop both `-d` and `--json` (foreground `--json` is rejected); never foreground-retry an existing-factory refusal; show its hint to the user and ask before `miravo stop` or a different `MIRAVO_HOME`.
- **`[NODE-OPCUA-W26] Certificate SAN is missing`:** self-signed cert warning; harmless, at most once after upgrade or hostname change.
- **`core.engineErrorsCount` > 0:** read `core.lastEngineError` in `/api/metrics`, then `miravo logs --tail 200 --no-follow --channels engine` for each one (also in `detached.log`). **`core.tickOverrunsCount` > 0 is a warning, not an error:** a tick took over 1.5x `--tick` of wall time. One or two at `--speed 1000` are harmless (GC, busy host) and values stay correct; if it climbs steadily, lower `--speed`, raise `--tick`, or reduce assets.
- **Asset quarantined / tags frozen:** `/api/metrics` `core.quarantinedAssetCount`, `/api/state` `isQuarantined: true`, `miravo logs --tail 50 --no-follow --json`. Repeated generator errors (out-of-range parameter, invalid coefficients) quarantine an asset. Frozen tags can retain their last quality. After unquarantining, verify a clean substep before relying on the feeder and one more for dependent input ports. Fix parameters, validate and lint. If `--fresh` is needed to discard stale parameters, get authorization to discard saved state first (SKILL.md step 8); verify zero quarantine and changing `/api/assets/:id` values.
- **No tags on MQTT:** (0) late subscriber: values are retained by default so `#` returns everything; with `retain: false`, slow-changing values show only on change. (1) Adapter started? `miravo status` shows `connected`; OPC UA/Modbus need the `protocols:` block or the flag. (2) Topic prefix: subscribe `#` first, then narrow. (3) A constant generator (MRN with `sigma: 0`) is a flat line: `miravo lint`. (4) `gap` effects give `bad` quality.
- **OPC UA write rejected:** `BadOutOfRange` outside `eu_range`, `BadNotWritable` on read members. Modbus exception 03 = bad quantity or rejected value; 02 = read-only/unmapped address (see run-and-observe.md). Rejected writes are not engine errors: adapter metric `rejectedWrites` counts them, the log warns on the first per member then one summary per 10 s.
- **Faults never fire:** (1) `rate_per_hour` realistic (Poisson in simulated hours; 3.6 ~ one per 1000 simulated s while the condition holds; 0 = inject only). (2) Process conditions also need the running guard true at the same time. (3) Stage-conditional faults need the stage: with `starting_hours: 0` you are `healthy` for thousands of hours. (4) Raise `--speed` instead of waiting.
- **Lifecycle stuck on `healthy`:** `starting_hours` too low or stages too long: see `lifecycle.stages[].duration_hours`.

## Production lines

| Message / symptom | Fix |
|---|---|
| `Invalid station 'x'. Fix: reference a unique assignment id with count: 1 in this same line.` | Give the assignment `id`, `count: 1` |
| `Station 'x' needs buffer_after.` | Every station except the last: `buffer_after: { capacity, initial }` |
| `Station model already declares 'x'` | Remove `state`, `good_count`, `scrap_count`, `time_*_s`, `run_id`... engine injects them |
| `Station 'x' already belongs to a line` on `load` | Station ids are unique across the factory; use other ids or `miravo reset` |
| `Asset 'x' is a station on line ...` on `remove` | `miravo unload <template>` or `miravo reset` |
| Inject succeeds but station stays `running` | Fault lacks `production_effect`, or wrong fault name (`miravo models inspect <model> --json`) |
| Clear says "Active faults: (none)" | The fault already expired (`duration_s`) |
| No downstream impact after a stop | Buffers absorb it: wait, or use small buffers / `initial: 0` |
| Counters reset, `run_id` changed | Expected after start/restart/reset/reload; never sum across `run_id`s |

## Protocol probes

| Symptom | Fix |
|---|---|
| `exit 1 UNSUPPORTED_PROBE_TARGET` | The target is an external broker, non-loopback endpoint, credentialed broker, or secured OPC UA. The simulation stays valid; verify with an application client and report the protocol as unverified until that client succeeds. |
| `exit 2 BIRTH_NOT_OBSERVED` (Sparkplug) | The probe missed the matching NBIRTH/DBIRTH for the current session. Report Sparkplug as unverified; repeating a late subscription alone cannot establish birth. For a user-requested deeper investigation, see [verify.md](verify.md#sparkplug-birth-gating): arrange OFFLINE before subscribing, then ONLINE while the broker stays up. Never request rebirth from the probe or restart its embedded broker. |
| `exit 2 INSUFFICIENT_OBSERVATIONS` | Increase `--timeout-ms`, lower `--samples`, or (for a constant Sparkplug metric with observed birth) use `--samples 1`. Retained publications may be old and count once. |
| `exit 2 DEADLINE_EXCEEDED` / `CONNECTION_FAILED` | Check listener readiness and credentials, then increase `--timeout-ms`. |
| `exit 3` member/coverage failure | The requested member is not served by that adapter. Check `miravo adapter inspect <proto> --json` for the served asset/member list and `protocol_scope`. |

## Observed behavior

- Vibration identical running vs stopped: wrap in a `gate` on `running`.
- Temperature snaps to ambient on stop: you hard-gated an inertial tag; gate the upstream reference.
- Speed noisy at rest: remove observation effects from slew-limited feedback.
- Data looks too clean: missing MRN overlay or per-cycle variation (authoring.md section 3).

## Still stuck

Ask for `miravo --version` and the failing command's `--json` output; point to `https://github.com/litmusautomation/miravo/issues` with that output, the bundle layout and repro steps. Do not fabricate fixes.
