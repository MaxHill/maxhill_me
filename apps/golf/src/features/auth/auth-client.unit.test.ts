import { expect, describe, it, afterEach, vi } from "vitest";
import { AuthClient } from "./auth-client";

// Suite registration keeps related cases together.
// oxlint-disable-next-line max-lines-per-function
describe("AuthClient", () => {
  const initialPath =
    window.location.pathname + window.location.search + window.location.hash;

  afterEach(async () => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", initialPath);
    sessionStorage.clear();
    await clearAuthStore();
  });

  it("handleCallback exchanges code and stores access token", async () => {
    const client = new AuthClient({
      exchange: async () => ({
        ["err"]: false,
        tokens: { access: "a1", refresh: "r1", expiresIn: 3600 },
      }),
    } as any);

    sessionStorage.setItem(
      "auth_challenge",
      JSON.stringify({ state: "s", verifier: "v" }),
    );
    window.history.replaceState({}, "", "/callback?code=abc&state=s");

    await client.handleCallback();

    const token = await readStoredValue("access_token");
    expect(token).to.equal("a1");
    expect(sessionStorage.getItem("auth_challenge")).to.equal(null);
  });

  it("getStoredUserID reads the user from the stored token without the network", async () => {
    const payload = btoa(JSON.stringify({ type: "user", properties: { userID: "user-123" } }));
    await seedTokens({ access: `header.${payload}.signature`, refresh: "r1", expiresIn: -60 });
    const offline = () => {
      throw new Error("no network expected");
    };
    const client = new AuthClient({ refresh: offline, verify: offline } as any);

    expect(await client.getStoredUserID()).to.equal("user-123");
  });

  it("getStoredUserID returns null for a guest or a malformed token", async () => {
    const client = new AuthClient({} as any);
    expect(await client.getStoredUserID()).to.equal(null);

    await seedTokens({ access: "not-a-jwt", refresh: "r1", expiresIn: 3600 });
    expect(await client.getStoredUserID()).to.equal(null);
  });

  it("getUserEmail fetches the signed-in user's email with the access token", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 3600 });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ email: "person@example.com" }), {
          status: 200,
        }),
      );
    const client = new AuthClient({
      refresh: async () => ({ ["err"]: false }),
    } as any);

    expect(await client.getUserEmail()).to.equal("person@example.com");
    expect(fetch).toHaveBeenCalledWith("http://localhost:3002/me", {
      headers: { Authorization: "Bearer a1" },
    });
  });

  it("getUserEmail returns null when the account request fails", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 3600 });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 401 }),
    );
    const client = new AuthClient({
      refresh: async () => ({ ["err"]: false }),
    } as any);

    expect(await client.getUserEmail()).to.equal(null);
  });

  it("getToken returns null and emits unauthenticated when refresh fails near expiry", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 1 });
    const client = new AuthClient({
      refresh: async () => ({ ["err"]: new Error("invalid refresh") }),
    } as any);

    const states: boolean[] = [];
    client.onAuthChange((authenticated) => states.push(authenticated));

    const token = await client.getToken();

    expect(token).to.equal(null);
    expect(states).to.deep.equal([false]);
    expect(await readStoredValue("access_token")).to.equal(null);
    expect(await readStoredValue("refresh_token")).to.equal(null);
  });

  it("getToken keeps the tokens when the refresh request fails offline", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 1 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = new AuthClient({
      refresh: async () => {
        throw new TypeError("Failed to fetch");
      },
    } as any);
    const states: boolean[] = [];
    client.onAuthChange((authenticated) => states.push(authenticated));

    expect(await client.getToken()).to.equal("a1");
    expect(states).to.deep.equal([]);
    expect(await readStoredValue("refresh_token")).to.equal("r1");
  });

  it("getToken returns cached token when not near expiry", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 3600 });
    const client = new AuthClient({
      refresh: async () => ({ ["err"]: false }),
    } as any);

    const token = await client.getToken();
    expect(token).to.equal("a1");
  });

  it("getToken with forceRefresh fetches new tokens while the access token is valid", async () => {
    await seedTokens({ access: "rejected", refresh: "r1", expiresIn: 3600 });
    // Like OpenAuth: given a valid `access`, refresh returns no tokens and makes no request.
    const client = new AuthClient({
      refresh: async (_refresh: string, options?: { access?: string }) =>
        options?.access
          ? { ["err"]: false }
          : { ["err"]: false, tokens: { access: "new", refresh: "r2", expiresIn: 3600 } },
    } as any);

    expect(await client.getToken({ forceRefresh: true })).to.equal("new");
    expect(await readStoredValue("access_token")).to.equal("new");
  });

  it("logout clears auth state and emits unauthenticated", async () => {
    await seedTokens({ access: "a1", refresh: "r1", expiresIn: 3600 });
    const client = new AuthClient({} as any);
    const states: boolean[] = [];
    client.onAuthChange((authenticated) => states.push(authenticated));

    await client.logout();

    expect(await readStoredValue("access_token")).to.equal(null);
    expect(await readStoredValue("refresh_token")).to.equal(null);
    expect(states).to.deep.equal([false]);
  });

  it("getToken refreshes and returns new access when token is near expiry", async () => {
    await seedTokens({ access: "old", refresh: "r1", expiresIn: 1 });
    const client = new AuthClient({
      refresh: async () => ({
        ["err"]: false,
        tokens: { access: "new", refresh: "r2", expiresIn: 3600 },
      }),
    } as any);

    const token = await client.getToken();

    expect(token).to.equal("new");
    expect(await readStoredValue("access_token")).to.equal("new");
    expect(await readStoredValue("refresh_token")).to.equal("r2");
  });

  it("handleCallback rejects when state does not match challenge", async () => {
    const client = new AuthClient({} as any);
    sessionStorage.setItem(
      "auth_challenge",
      JSON.stringify({ state: "expected", verifier: "v" }),
    );
    window.history.replaceState({}, "", "/callback?code=abc&state=wrong");

    let caught: unknown;
    try {
      await client.handleCallback();
    } catch (error) {
      caught = error;
    }

    expect(caught).to.be.instanceOf(Error);
    expect((caught as Error).message).to.equal("Invalid authorization state");
  });
});

async function seedTokens(tokens: {
  access: string;
  refresh: string;
  expiresIn: number;
}): Promise<void> {
  const db = await openAuthDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("tokens", "readwrite");
    const store = tx.objectStore("tokens");
    store.put(tokens.access, "access_token");
    store.put(tokens.refresh, "refresh_token");
    store.put(Date.now() + tokens.expiresIn * 1000, "expires_at");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx["err"]);
  });
  db.close();
}

async function readStoredValue(key: string): Promise<string | null> {
  const db = await openAuthDb();
  const value = await new Promise<unknown>((resolve, reject) => {
    const tx = db.transaction("tokens", "readonly");
    const request = tx.objectStore("tokens").get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request["err"]);
  });
  db.close();

  return typeof value === "string" ? value : null;
}

async function openAuthDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("golf-auth", 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("tokens")) {
        request.result.createObjectStore("tokens");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request["err"]);
  });
}

async function clearAuthStore(): Promise<void> {
  const db = await openAuthDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("tokens", "readwrite");
    tx.objectStore("tokens").clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx["err"]);
  });
  db.close();
}
