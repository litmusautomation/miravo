<p align="center">
  <img src="https://miravo.litmus.io/miravo-logo.webp" alt="Miravo" width="120" />
</p>

<p align="center"><strong>A simulated factory your software can connect to.</strong></p>

<p align="center"><strong>Miravo</strong> (pronounced <code>mih-RAH-voh</code>) is an open-source factory simulator. Tell your agent the plant you need and it builds it, runs it and hands you the endpoints. Then break a machine and watch your software react.</p>

<p align="center">
  <img src="https://miravo.litmus.io/floors/smart-factory.webp" alt="Miravo factory floor" width="80%" />
</p>

---

## Get started

Paste this into Claude Code, Codex or any agent that loads Agent Skills:

```text
Set me up with Miravo. Fetch https://miravo.litmus.io/agent-setup.md and follow it.
```

Your agent installs Miravo and offers you a running factory. Name your own plant in the prompt and it builds that instead.

Then ask in plain language:

- "Build a chocolate factory with tempering, enrobing, a cooling tunnel and a wrapper that jams every few hours. Then draw it live."
- "Simulate an offshore gas platform on OPC UA and make the export compressor surge."
- "Spin up 500 CNC machines on Modbus so I can load-test my historian."
- "Run a brewery for a simulated month at 1000x and tell me which pump fails first."
- "Trip a chiller in the data-center cooling plant and show me how fast the server rooms heat up."
- "Here's our P&ID. Build the plant from it and give me the OPC UA tags."

### Or install it yourself

macOS and Linux:

```shell
curl -fsSL https://miravo.litmus.io/install | bash
```

Windows (x64), in PowerShell:

```powershell
irm https://miravo.litmus.io/install.ps1 | iex
```

Then open a new terminal and start your first factory:

```shell
miravo start -t smart-factory
```

npm, on any of those platforms with Node.js 18 or later:

```shell
npm install -g @litmusio/miravo
```

Docker:

```shell
docker run --rm -p 127.0.0.1:8080:8080 -p 127.0.0.1:1883:1883 -p 127.0.0.1:4840:4840 -p 127.0.0.1:1502:1502 ghcr.io/litmusautomation/miravo:latest
```

The Console is served at `http://127.0.0.1:8080`. The install scripts and the standalone binaries need neither Node.js nor Docker. [All install options](https://miravo.litmus.io/docs#install-miravo-yourself)

Add the agent skill, which drives the `miravo` CLI:

```shell
npx skills add litmusautomation/miravo --skill miravo
```

## Run a Detroit machining line with Litmus Edge

Trigger an air leak mid-order. Watch Miravo’s robots and press respond, trace the pressure drop through Litmus Edge, then check Grafana for the first good part after the repair.

Start Docker and load [Litmus Edge](https://portal.litmus.io/downloads). If you accept the Litmus Edge terms, run this from the root of the Miravo repository.

```sh
docker compose -f demo.yml --profile accept-eula up --wait
```

Open Grafana at `http://localhost:3000/?kiosk` to [follow the first part](https://github.com/litmusautomation/miravo/tree/main/examples/miravo-litmus-edge-dfd#watch-the-first-part) without signing in. For Miravo and Litmus Edge, use `admin` and `Miravo@Litmus1` on your local demo.

## Who it's for

- Dashboards, historians, UNS pipelines, MES and OEE apps that need structured live data.
- Alarm, SCADA, HMI and BMS integrations that need faults to react to.
- Edge analytics and predictive maintenance that need wear and failures.
- Industrial AI agents that read the plant and act on it. Miravo is the live plant, with faults you place and an event log of what happened. It does not score the agent. See [Evaluate Industrial Agents](https://miravo.litmus.io/docs/agent-testing).
- Demos, CI tests and load tests that need the same plant every run.

Miravo is for development and testing, not for operational control.

## Documentation

- [Quick Start](https://miravo.litmus.io/docs) and [What is Miravo?](https://miravo.litmus.io/docs/what-is-miravo)
- [AI agents](https://miravo.litmus.io/docs/agents) and [Evaluate Industrial Agents](https://miravo.litmus.io/docs/agent-testing)
- [Templates](https://miravo.litmus.io/docs/templates) and [asset models](https://miravo.litmus.io/docs/core/asset-models)
- [Protocols](https://miravo.litmus.io/docs/protocols): OPC UA, Modbus TCP, Siemens S7, MQTT, Sparkplug B
- [Integrations](https://miravo.litmus.io/docs/integrations): Litmus Edge
- [Console](https://miravo.litmus.io/docs/console)
- [CLI reference](https://miravo.litmus.io/docs/cli/reference)

## Contributing, security and support

Contributions are welcome. Read [CONTRIBUTING.md](https://github.com/litmusautomation/miravo/blob/main/CONTRIBUTING.md) for the development process, how to submit a pull request, and the sign-off every commit needs. Found a bug or have an idea? [Open an issue](https://github.com/litmusautomation/miravo/issues).

Every listener binds `127.0.0.1` by default, and the protocol endpoints have no authentication. Read [Security](https://miravo.litmus.io/docs/cli/security) before you expose them. Report vulnerabilities as described in [SECURITY.md](https://github.com/litmusautomation/miravo/blob/main/SECURITY.md).

Miravo is a community-driven open-source project, not a supported Litmus commercial product. Issues and pull requests are reviewed as time permits, with no guaranteed response times or SLAs. For commercial support, see the Litmus Industrial Data Platform at [litmus.io](https://litmus.io). Please do not open Litmus product support tickets on GitHub.

## Credit

Miravo is the brainchild of [Amine Amaach](https://www.linkedin.com/in/amine-amaach), who architected and built this solution from the ground up here at Litmus. This project stands as a testament to his exceptional technical vision, software design, and problem-solving skills. We are incredibly proud to champion his work and officially open-source it under the Litmus Automation GitHub organization, ensuring his contributions can drive impact across the broader developer community.

## License

Miravo is licensed under [AGPL-3.0-only](https://github.com/litmusautomation/miravo/blob/main/LICENSE). See [NOTICE](https://github.com/litmusautomation/miravo/blob/main/NOTICE) for attribution. Third-party components are listed in [THIRD_PARTY_NOTICES.md](https://github.com/litmusautomation/miravo/blob/main/THIRD_PARTY_NOTICES.md); the full dependency list and licence texts ship inside every release package, archive and image.

"Litmus" and the Litmus logos are trademarks of Litmus Automation. The licence grants no right to use them. Forks and derivative works must use a different name and branding.
