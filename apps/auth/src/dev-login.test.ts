import { afterAll, beforeAll, expect, test } from "bun:test";
import { createClient } from "@openauthjs/openauth/client";
import { startDevLogin } from "./dev-login";
import { subjects } from "./subjects";

const origin = "http://localhost:8081";
const callback = `${origin}/callback`;
let server: ReturnType<typeof startDevLogin>;
let client: ReturnType<typeof createClient>;

beforeAll(() => {
  server = startDevLogin(0);
  client = createClient({ clientID: "golf-app", issuer: server.issuerUrl });
});
afterAll(() => server?.stop());

async function authorize() {
  const { url, challenge } = await client.authorize(callback, "code", { pkce: true });
  const start = await fetch(url, { redirect: "manual" });
  expect(start.status).toBe(302);
  expect(start.headers.get("location")).toBe("/__dev/authorize");
  const cookie = start.headers.get("set-cookie")?.split(";", 1)[0];
  if (!cookie) {
    throw new Error("Missing OpenAuth authorization cookie");
  }

  const signIn = await fetch(`${server.issuerUrl}/__dev/authorize`, {
    headers: { cookie },
    redirect: "manual",
  });
  expect(signIn.status).toBe(302);
  const target = new URL(signIn.headers.get("location") ?? "");
  expect(target.origin + target.pathname).toBe(callback);
  expect(target.searchParams.get("state")).toBe(challenge.state);
  const code = target.searchParams.get("code");
  if (!code || !challenge.verifier) {
    throw new Error("Missing OAuth code or verifier");
  }
  return { code, verifier: challenge.verifier };
}

test("signs in the fixed fuzz user through Golf's PKCE flow", async () => {
  const { code, verifier } = await authorize();
  const exchanged = await client.exchange(code, callback, verifier);
  if (exchanged.err) {
    throw exchanged.err;
  }
  const token = exchanged.tokens.access;
  const verified = await client.verify(subjects, token);
  expect(verified.err).toBeUndefined();

  const me = await fetch(`${server.issuerUrl}/me`, {
    headers: { origin, authorization: `Bearer ${token}` },
  });
  expect(me.status).toBe(200);
  expect(me.headers.get("access-control-allow-origin")).toBe(origin);
  expect(await me.json()).toEqual({ email: "bombadil@example.invalid" });
  expect((await client.exchange(code, callback, verifier)).err).toBeDefined();
});

test("rejects a wrong PKCE verifier and a foreign callback", async () => {
  const { code } = await authorize();
  expect((await client.exchange(code, callback, "wrong-verifier")).err).toBeDefined();

  const { url } = await client.authorize("https://example.invalid/callback", "code", { pkce: true });
  const res = await fetch(url, { redirect: "manual" });
  expect(res.status).toBe(400);
  expect(res.headers.get("location")).toBeNull();
});

test("rejects attempts to switch provider or forward a different issuer host", async () => {
  const { url } = await client.authorize(callback, "code", { pkce: true });
  const withProvider = new URL(url);
  withProvider.searchParams.set("provider", "password");
  expect((await fetch(withProvider, { redirect: "manual" })).status).toBe(400);
  expect((await fetch(url, {
    headers: { "x-forwarded-host": "example.invalid" },
    redirect: "manual",
  })).status).toBe(403);
});

test("serves JWKS to the sync client when its Host header omits the port", async () => {
  const res = await fetch(`${server.issuerUrl}/.well-known/jwks.json`, {
    headers: { host: "localhost" },
  });
  expect(res.status).toBe(200);
});

test("limits dev token CORS to the Golf fuzz origin", async () => {
  const tokenUrl = `${server.issuerUrl}/token`;
  const preflight = await fetch(tokenUrl, { method: "OPTIONS", headers: { origin } });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);

  const foreign = await fetch(tokenUrl, {
    method: "POST",
    headers: { origin: "https://example.invalid" },
    body: new URLSearchParams({ grant_type: "authorization_code" }),
  });
  expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
});
