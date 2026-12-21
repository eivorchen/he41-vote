// Deploy with verify_jwt=false. Only status and vote are public actions.
// The deployment script substitutes a SHA-256 digest, never a host key.
const hostHash = "__ADMIN_SHA256__";
const encoder = new TextEncoder();
const hex64 = /^[0-9a-f]{64}$/;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const errors = {
  INVALID: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
  DUPLICATE: 409, NOT_OPEN: 409, INTERNAL: 500,
};
type Payload = Record<string, unknown>;

function fail(error: keyof typeof errors) {
  return Response.json({ error }, { status: errors[error], headers: cors });
}

function object(value: unknown): value is Payload {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function digest(value: unknown): value is string {
  return typeof value === "string" && hex64.test(value);
}

async function isHost(key: unknown) {
  if (!digest(hostHash) || typeof key !== "string" || !key || key.length > 512) return false;
  const hashed = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(key)));
  let diff = 0;
  for (let i = 0; i < hashed.length; i++) {
    diff |= hashed[i] ^ parseInt(hostHash.slice(i * 2, i * 2 + 2), 16);
  }
  return diff === 0;
}

async function readBody(req: Request): Promise<unknown> {
  if (!req.body || Number(req.headers.get("content-length")) > 32768) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let raw = "", size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 32768) {
      await reader.cancel();
      return null;
    }
    raw += decoder.decode(value, { stream: true });
  }
  return JSON.parse(raw + decoder.decode());
}

// Rebuild the payload for every action so the host secret and unrelated
// fields never reach PostgREST. All vote and state checks also run in SQL.
async function payload(data: Payload): Promise<Payload | Response> {
  const { action, id, round, state, box, n, device, fp, choices } = data;
  if (action === "create" || action === "admin" || action === "state") {
    if (!await isHost(data.admin)) return fail("FORBIDDEN");
  }
  if (!digest(id)) return fail("INVALID");
  switch (action) {
    case "create":
      if (typeof box !== "string" || !box.length || encoder.encode(box).length > 12000 ||
          typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 100) return fail("INVALID");
      return { action, id, box, n };
    case "admin":
      return { action, id };
    case "state":
      if ((round !== "party" && round !== "review") ||
          (state !== "open" && state !== "closed")) return fail("INVALID");
      return { action, id, round, state };
    case "status": {
      const out: Payload = { action, id };
      for (const kind of ["device", "fp"]) {
        const supplied = data[kind];
        if (supplied == null || supplied === "") continue;
        if (!object(supplied)) return fail("INVALID");
        const pair: Payload = {};
        for (const name of ["party", "review"]) {
          const value = supplied[name];
          if (value == null || value === "") continue;
          if (!digest(value)) return fail("INVALID");
          pair[name] = value;
        }
        out[kind] = pair;
      }
      return out;
    }
    case "vote":
      if ((round !== "party" && round !== "review") || !digest(device) ||
          (fp != null && fp !== "" && !digest(fp)) || !Array.isArray(choices) ||
          choices.length > 4 || !choices.every(Number.isInteger)) return fail("INVALID");
      return { action, id, round, device, fp: fp ?? "", choices };
    default:
      return fail("INVALID");
  }
}

async function rpc(p: Payload) {
  const url = Deno.env.get("SUPABASE_URL");
  const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  const key = keys?.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || !url) return fail("INTERNAL");
  const headers = new Headers({ apikey: key, "Content-Type": "application/json" });
  if (!key.startsWith("sb_secret_")) headers.set("Authorization", "Bearer " + key);
  const response = await fetch(url + "/rest/v1/rpc/he41_ballot", {
    method: "POST", headers, body: JSON.stringify({ p }), redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return fail("INTERNAL");
  }
  const result = await response.json();
  if (!object(result)) return fail("INTERNAL");
  if (result.error) {
    const code = result.error;
    if (typeof code !== "string" || !Object.hasOwn(errors, code)) return fail("INTERNAL");
    return fail(code as keyof typeof errors);
  }
  return Response.json(result, { headers: cors });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return fail("INVALID");
  try {
    const body = await readBody(req).catch(() => null);
    if (!object(body)) return fail("INVALID");
    const p = await payload(body);
    return p instanceof Response ? p : await rpc(p);
  } catch {
    // Never log a ballot, credential, or database error body.
    return fail("INTERNAL");
  }
});
