export interface LEClientConfig {
  baseUrl: string;
  timeoutMs?: number;
}

// LE ships with a self-signed certificate; rejectUnauthorized must be false
// because there is no CA bundle to trust in this demo network.
const TLS_OPTS = { rejectUnauthorized: false };

const UPLOAD_TIMEOUT_MS = 10 * 60 * 1_000;

export class LEClient {
  readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: LEClientConfig) {
    this.baseUrl = config.baseUrl;
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  async post<T = unknown>(path: string, body: unknown, auth?: string) {
    return this.request<T>("POST", path, body, auth);
  }

  async put<T = unknown>(path: string, body: unknown, auth?: string) {
    return this.request<T>("PUT", path, body, auth);
  }

  async get<T = unknown>(path: string, auth?: string) {
    return this.request<T>("GET", path, undefined, auth);
  }

  async delete(path: string, auth?: string): Promise<{ status: number; raw?: string }> {
    const { status, text } = await this.rawFetch("DELETE", path, auth);
    return { status, raw: text || undefined };
  }

  async getRaw(path: string, auth?: string): Promise<{ status: number; text: string }> {
    return this.rawFetch("GET", path, auth);
  }

  async uploadMultipart(
    path: string,
    fileData: Uint8Array,
    fileName: string,
    extraHeaders: Record<string, string>,
    auth?: string,
  ): Promise<{ status: number; data: unknown }> {
    const formData = new FormData();
    formData.append("file", new Blob([fileData as Uint8Array<ArrayBuffer>]), fileName);

    const headers: Record<string, string> = { ...extraHeaders };
    if (auth) headers["Authorization"] = auth;

    const resp = await fetch(`${this.baseUrl}${path}`, {
      method: "PUT",
      redirect: "error",
      headers,
      body: formData,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      tls: TLS_OPTS,
    });

    const ct = resp.headers.get("content-type") ?? "";
    const data = ct.includes("application/json") ? await resp.json() : await resp.text();
    return { status: resp.status, data };
  }

  async gql<T = unknown>(
    path: string,
    query: string,
    variables?: Record<string, unknown>,
    auth?: string,
  ): Promise<{ status: number; data: T; errors?: Array<{ message: string }> }> {
    const body: Record<string, unknown> = { query };
    if (variables) body.variables = variables;
    const result = await this.post<{ data: T; errors?: Array<{ message: string }> }>(
      path,
      body,
      auth,
    );
    return {
      status: result.status,
      data: result.data?.data ?? (null as T),
      errors: result.data?.errors,
    };
  }

  private async rawFetch(
    method: string,
    path: string,
    auth?: string,
  ): Promise<{ status: number; text: string }> {
    const resp = await fetch(`${this.baseUrl}${path}`, {
      method,
      redirect: "error",
      headers: auth ? { Authorization: auth } : {},
      signal: AbortSignal.timeout(this.timeoutMs),
      tls: TLS_OPTS,
    });
    return { status: resp.status, text: await resp.text() };
  }

  private async request<T>(
    method: string,
    path: string,
    body: unknown,
    auth?: string,
  ): Promise<{ status: number; data: T; raw?: string }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (auth) headers["Authorization"] = auth;

    const init: RequestInit = {
      method,
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
      // @ts-expect-error — Bun extension for self-signed certs
      tls: TLS_OPTS,
    };
    if (body !== undefined) init.body = JSON.stringify(body);

    const resp = await fetch(`${this.baseUrl}${path}`, init);
    const ct = resp.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      return { status: resp.status, data: (await resp.json()) as T };
    }
    const text = await resp.text();
    return { status: resp.status, data: null as T, raw: text || undefined };
  }
}

export function basicAuth(apiToken: string): string {
  return `Basic ${btoa(`${apiToken}:`)}`;
}

export function bearerAuth(jwt: string): string {
  return `Bearer ${jwt}`;
}
