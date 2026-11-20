import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import getPort, { portNumbers } from "get-port";

const pickPort = (from: number, to: number) => getPort({ port: portNumbers(from, to) });

process.env.MIRAVO_E2E_ADMIN_PORT ??= String(await pickPort(8076, 8176));
process.env.MIRAVO_E2E_CONSOLE_PORT ??= String(await pickPort(5174, 5274));
process.env.MIRAVO_E2E_OPCUA_PORT ??= String(await pickPort(4841, 4941));
process.env.MIRAVO_E2E_MQTT_PORT ??= String(await pickPort(1884, 1984));
process.env.MIRAVO_E2E_MODBUS_PORT ??= String(await pickPort(8502, 8602));

process.env.MIRAVO_E2E_ANON_ADMIN_PORT ??= String(await pickPort(8177, 8277));
process.env.MIRAVO_E2E_ANON_CONSOLE_PORT ??= String(await pickPort(5275, 5375));
process.env.MIRAVO_E2E_ANON_OPCUA_PORT ??= String(await pickPort(4942, 5042));
process.env.MIRAVO_E2E_ANON_MQTT_PORT ??= String(await pickPort(1985, 2085));
process.env.MIRAVO_E2E_ANON_MODBUS_PORT ??= String(await pickPort(8603, 8703));

const ADMIN_PORT = Number(process.env.MIRAVO_E2E_ADMIN_PORT);
const ADMIN_URL = `http://127.0.0.1:${ADMIN_PORT}`;
const ADMIN_API_URL = `${ADMIN_URL}/api`;
const CONSOLE_PORT = Number(process.env.MIRAVO_E2E_CONSOLE_PORT);
const CONSOLE_URL = `http://localhost:${CONSOLE_PORT}`;
const OPCUA_PORT = Number(process.env.MIRAVO_E2E_OPCUA_PORT);
const MQTT_PORT = Number(process.env.MIRAVO_E2E_MQTT_PORT);
const MODBUS_PORT = Number(process.env.MIRAVO_E2E_MODBUS_PORT);

const ANON_ADMIN_PORT = Number(process.env.MIRAVO_E2E_ANON_ADMIN_PORT);
const ANON_ADMIN_URL = `http://127.0.0.1:${ANON_ADMIN_PORT}`;
const ANON_ADMIN_API_URL = `${ANON_ADMIN_URL}/api`;
const ANON_CONSOLE_PORT = Number(process.env.MIRAVO_E2E_ANON_CONSOLE_PORT);
const ANON_CONSOLE_URL = `http://localhost:${ANON_CONSOLE_PORT}`;
const ANON_OPCUA_PORT = Number(process.env.MIRAVO_E2E_ANON_OPCUA_PORT);
const ANON_MQTT_PORT = Number(process.env.MIRAVO_E2E_ANON_MQTT_PORT);
const ANON_MODBUS_PORT = Number(process.env.MIRAVO_E2E_ANON_MODBUS_PORT);

const e2eHome = (adminPort: number) => join(tmpdir(), `miravo-e2e-${adminPort}`);

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["html", { open: "never" }], ["list"]],

  timeout: 15_000,
  expect: { timeout: 5_000 },

  use: {
    baseURL: CONSOLE_URL,
    trace: "on-first-retry",

    actionTimeout: 5_000,
    navigationTimeout: 10_000,

    viewport: { width: 1280, height: 720 },
  },

  webServer: [
    {
      command: [
        "bun run packages/cli/src/index.ts start",
        "--template smart-factory",
        `--admin-port ${ADMIN_PORT}`,
        `--opcua-port ${OPCUA_PORT}`,
        `--mqtt-port ${MQTT_PORT}`,
        `--modbus-port ${MODBUS_PORT}`,
        "--fresh",
        "--seed 42",
        "--no-ui",
      ].join(" "),
      cwd: "../..",
      env: {
        MIRAVO_ADMIN_PASSWORD: "admin",
        MIRAVO_HOME: e2eHome(ADMIN_PORT),
      },
      url: `${ADMIN_API_URL}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `MIRAVO_API_URL=${ADMIN_URL} bun run dev --port ${CONSOLE_PORT}`,
      url: CONSOLE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: [
        "bun run packages/cli/src/index.ts start",
        "--template smart-factory",
        `--admin-port ${ANON_ADMIN_PORT}`,
        `--opcua-port ${ANON_OPCUA_PORT}`,
        `--mqtt-port ${ANON_MQTT_PORT}`,
        `--modbus-port ${ANON_MODBUS_PORT}`,
        "--no-auth",
        "--fresh",
        "--seed 42",
        "--no-ui",
      ].join(" "),
      cwd: "../..",
      env: { MIRAVO_HOME: e2eHome(ANON_ADMIN_PORT) },
      url: `${ANON_ADMIN_API_URL}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `MIRAVO_API_URL=${ANON_ADMIN_URL} bun run dev --port ${ANON_CONSOLE_PORT}`,
      url: ANON_CONSOLE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],

  projects: [
    {
      name: "auth",
      testDir: "./tests",
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: "chromium",
      testIgnore: /(anonymous|factory-lifecycle|factory-edge)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        storageState: "playwright/.auth/admin.json",
      },
      dependencies: ["auth"],
    },
    {
      name: "anonymous",
      testMatch: /(anonymous|factory-lifecycle|factory-edge)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: ANON_CONSOLE_URL,
      },
    },
  ],
});
