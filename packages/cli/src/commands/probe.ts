import { ADMIN_URL_OPTION_DESCRIPTION } from "../lib/admin-client.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { runProbe } from "../lib/probe/run.ts";
import { PROBE_PROTOCOLS } from "../lib/probe/types.ts";

interface ProbeOptions {
  readonly asset: string;
  readonly member: string[];
  readonly samples: string;
  readonly intervalMs: string;
  readonly timeoutMs: string;
  readonly adminUrl?: string;
  readonly json?: boolean;
}

export function registerProbeCommand(program: MiravoCommand): void {
  program
    .command("probe <protocol>")
    .description("Collect actual protocol traffic for one asset (read-only)")
    .requiredOption("--asset <id>", "One asset ID")
    .requiredOption(
      "--member <name>",
      "Member to observe; repeat for multiple members",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .option("--samples <n>", "Actual observations required per member", "2")
    .option("--interval-ms <n>", "Spacing between pull-read rounds in milliseconds", "1000")
    .option("--timeout-ms <n>", "Total wall deadline including discovery and cleanup", "15000")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--json", "Output JSON")
    .notes(
      `Protocols: ${PROBE_PROTOCOLS.join(", ")}.
Only managed loopback listeners are supported; external or credentialed brokers and
secured OPC UA require an application client. Discovery uses MIRAVO_ADMIN_PASSWORD
or saved credentials. The probe never writes equipment or requests rebirth.
Defaults: 2 observations, 1000 ms pull spacing, 15000 ms deadline.
Pull reads can verify constant values. Publications are counted only when received;
a retained publication counts once and may be old. Sparkplug requires an observed birth.
Protocol timestamps may be simulation-anchored; receive time does not prove freshness.
Unchanged values do not prove causal behavior.
Exits: 1 usage/unsupported target; 2 connection/deadline/auth/insufficient observations;
3 member/coverage; 4 internal. Mixed failures use the highest number.`,
    )
    .examples([
      ["miravo probe mqtt --asset pump-001 --member pressure --samples 1 --json"],
      ["miravo probe modbus --asset pump-001 --member pressure --member running --json"],
    ])
    .action(async (protocol: string, options: ProbeOptions) => {
      const result = await runProbe({
        protocol,
        asset: options.asset,
        members: options.member,
        samples: Number(options.samples),
        intervalMs: Number(options.intervalMs),
        timeoutMs: Number(options.timeoutMs),
        ...(options.adminUrl ? { adminUrl: options.adminUrl } : {}),
      });
      if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
      else {
        process.stdout.write(
          `${result.protocol}${result.endpoint ? ` ${result.endpoint}` : ""}: ${result.outcome.code}\n`,
        );
        for (const member of result.results)
          process.stdout.write(
            `${member.asset}/${member.member}: ${member.outcome.code} (${member.observations.length} observations)\n`,
          );
        process.stdout.write(
          `${result.outcome.message}\n${result.outcome.fix ? `Fix: ${result.outcome.fix}\n` : ""}`,
        );
      }
      process.exitCode = result.outcome.exitCode;
    });
}
