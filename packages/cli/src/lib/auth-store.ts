import { mkdir } from "node:fs/promises";
import { resolveMiravoHome } from "@miravo/core";
import type { PersistedCredential } from "@miravo/shared";
import { MiravoError, PersistedCredentialSchema } from "@miravo/shared";
import { DEFAULT_ADMIN_PASSWORD } from "@miravo/shared/admin";

function authFilePath(): string {
  return `${resolveMiravoHome()}/auth.json`;
}

function invalidCredentialFileError(filePath: string): MiravoError {
  return new MiravoError(
    `Invalid admin credential file: ${filePath}.`,
    `Delete ${filePath}, or replace it with {"password":"<admin-password>"}.`,
    "AUTH_CONFIG_INVALID",
  );
}

/** Load persisted credential from ~/.miravo/auth.json. Returns null only when missing. */
export async function loadCredential(): Promise<PersistedCredential | null> {
  const filePath = authFilePath();
  const file = Bun.file(filePath);
  if (!(await file.exists())) return null;

  let raw: unknown;
  try {
    raw = await file.json();
  } catch {
    throw invalidCredentialFileError(filePath);
  }

  const result = PersistedCredentialSchema.safeParse(raw);
  if (!result.success) throw invalidCredentialFileError(filePath);
  return result.data;
}

/** Persist credential to ~/.miravo/auth.json with restricted permissions. */
export async function saveCredential(password: string): Promise<void> {
  const filePath = authFilePath();
  const dir = resolveMiravoHome();
  await mkdir(dir, { recursive: true });
  const data: PersistedCredential = { password };
  await Bun.write(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
}

/**
 * Argon2id at the OWASP minimum (19 MiB, 2 passes). The hash only lives in memory to compare login
 * attempts, and Bun's default of 64 MiB stays resident after the first hash.
 */
const ARGON2_OPTIONS = { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 } as const;

/** Hash a password on first use, so a factory nobody logs into never pays for Argon2 memory. */
export function lazyPasswordHash(password: string): () => Promise<string> {
  let hash: Promise<string> | undefined;
  return () => {
    hash ??= Bun.password.hash(password, ARGON2_OPTIONS);
    return hash;
  };
}

interface ResolvedPassword {
  readonly passwordHash: () => Promise<string>;
  readonly isDefault: boolean;
  readonly source: "env" | "file" | "default";
}

/**
 * Resolve the admin password with priority:
 *   1. MIRAVO_ADMIN_PASSWORD env var (plaintext → hashed)
 *   2. ~/.miravo/auth.json (plaintext → hashed)
 *   3. Default "admin" (plaintext → hashed)
 */
export async function resolveAdminPassword(): Promise<ResolvedPassword> {
  const envPassword = Bun.env["MIRAVO_ADMIN_PASSWORD"];
  if (envPassword && envPassword.trim().length > 0) {
    return {
      passwordHash: lazyPasswordHash(envPassword),
      isDefault: false,
      source: "env",
    };
  }

  const credential = await loadCredential();
  if (credential) {
    return {
      passwordHash: lazyPasswordHash(credential.password),
      isDefault: false,
      source: "file",
    };
  }

  return {
    passwordHash: lazyPasswordHash(DEFAULT_ADMIN_PASSWORD),
    isDefault: true,
    source: "default",
  };
}
