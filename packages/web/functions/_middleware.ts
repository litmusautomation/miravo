type AssetsBinding = {
  fetch: (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
};

type Env = {
  ASSETS?: AssetsBinding;
};

type Context = {
  env: Env;
  request: Request;
  next: (input?: Request | string, init?: RequestInit) => Promise<Response>;
};

export async function onRequest(ctx: Context): Promise<Response> {
  const { request } = ctx;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return ctx.next();
  }

  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  if (!accept.includes("text/markdown")) {
    return ctx.next();
  }

  const url = new URL(request.url);
  const candidates = buildCandidates(url.pathname);

  for (const candidate of candidates) {
    const candidateUrl = new URL(candidate, url.origin);
    const assetResponse = await fetchAsset(ctx, candidateUrl, request);
    if (assetResponse?.ok) {
      const body = await assetResponse.text();
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=300, must-revalidate",
          Vary: "Accept",
          "X-Markdown-Source": candidate,
        },
      });
    }
  }

  return ctx.next();
}

async function fetchAsset(ctx: Context, target: URL, original: Request): Promise<Response | null> {
  const proxied = new Request(target.toString(), {
    method: "GET",
    headers: { "user-agent": original.headers.get("user-agent") ?? "" },
  });

  if (ctx.env.ASSETS?.fetch) {
    try {
      return await ctx.env.ASSETS.fetch(proxied);
    } catch {
      return null;
    }
  }

  try {
    return await ctx.next(proxied);
  } catch {
    return null;
  }
}

function buildCandidates(pathname: string): string[] {
  const stripped = stripLocalePrefix(pathname);
  const trimmed = stripTrailingSlash(stripped);

  if (trimmed === "" || trimmed === "/") {
    return ["/llms-full.txt"];
  }

  if (trimmed === "/docs") {
    return ["/docs.mdx"];
  }

  if (trimmed.startsWith("/docs/")) {
    return [`${trimmed}.mdx`, `${trimmed}/index.mdx`];
  }

  return [`${trimmed}.mdx`];
}

function stripLocalePrefix(pathname: string): string {
  if (pathname === "/fr" || pathname === "/fr/") return "/";
  if (pathname.startsWith("/fr/")) return pathname.slice(3);
  return pathname;
}

function stripTrailingSlash(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}
