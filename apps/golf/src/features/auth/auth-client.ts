/**
 * Auth client for the golf app.
 * Manages OAuth flow via OpenAuth client SDK, token persistence (IndexedDB),
 * and identity resolution.
 *
 * Exported as a singleton instance — the auth state is inherently global
 * (shared IndexedDB, single set of listeners).
 */

import { createClient } from "@openauthjs/openauth/client";
import { promisifyIDBRequest, promisifyIDBTransaction } from "@maxhill/stdx";
import { rememberReturnPath } from "../../../../shared/tenant-data";
import type { Challenge, Client as OpenAuthClient, Tokens } from "@openauthjs/openauth/client";

const AUTH_URL = import.meta.env.VITE_AUTH_URL || "http://localhost:3002";
const CLIENT_ID = "golf-app";
const REDIRECT_URI = `${window.location.origin}/callback`;
const CHALLENGE_KEY = "auth_challenge";

const DB_NAME = "golf-auth";
const DB_VERSION = 2;
const TOKENS_STORE_NAME = "tokens";

type AuthChangeCallback = (authenticated: boolean) => void;
export type UserSubjects = {
  userID: string;
};

export class AuthClient {
  private listeners: Set<AuthChangeCallback> = new Set();
  private openAuthClient: OpenAuthClient;

  constructor(openAuthClient?: OpenAuthClient) {
    window.addEventListener("storage", (event) => {
      if (event.key === "golf-auth-change") {
        void this.getStoredUserID()
          .then((id) => this.notifyListeners(!!id, false))
          .catch((error) => console.warn("Could not refresh account state", error));
      }
    });
    this.openAuthClient =
      openAuthClient ??
      createClient({
        clientID: CLIENT_ID,
        issuer: AUTH_URL,
      });
  }

  // --- Public API ---

  /**
   * Initiates the OpenAuth PKCE authorization redirect flow.
   */
  async authorize(): Promise<void> {
    rememberReturnPath();
    const result = await this.openAuthClient.authorize(REDIRECT_URI, "code", {
      pkce: true,
    });

    sessionStorage.setItem(CHALLENGE_KEY, JSON.stringify(result.challenge));
    window.location.href = result.url;
  }

  /**
   * Handles the OAuth callback by exchanging the authorization code for tokens
   * via OpenAuth.
   */
  async handleCallback(): Promise<void> {
    const parameters = getCallbackParams(window.location);
    const authError = parameters.get("error");
    if (authError) {
      const description = parameters.get("error_description");
      throw new Error(
        description
          ? `Authorization failed: ${authError} (${description})`
          : `Authorization failed: ${authError}`,
      );
    }

    const code = parameters.get("code");
    const state = parameters.get("state");
    const challenge = readChallenge();

    if (!code || !state || !challenge?.verifier) {
      throw new Error("Missing authorization code or code verifier");
    }

    if (state !== challenge.state) {
      throw new Error("Invalid authorization state");
    }

    sessionStorage.removeItem(CHALLENGE_KEY);

    const exchanged = await this.openAuthClient.exchange(
      code,
      REDIRECT_URI,
      challenge.verifier,
    );
    if (exchanged["err"]) {
      throw new Error(`Token exchange failed: ${exchanged["err"].message}`);
    }

    await this.saveTokens(exchanged.tokens);

    this.notifyListeners(true);
  }

  /**
   * Returns a valid access token and refreshes if needed.
   * Returns null if the user is not authenticated.
   *
   * @param forceRefresh - Always hit the refresh endpoint (e.g. after HTTP 401).
   */
  async getToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
    const access = await this.dbGet<string>("access_token");
    if (!access) {
      return null;
    }

    const expiresAt = await this.dbGet<number>("expires_at");
    const isNearExpiry = !expiresAt || Date.now() > expiresAt - 30_000;
    const shouldRefresh = options?.forceRefresh === true || isNearExpiry;

    if (!shouldRefresh) {
      return access;
    }

    const refresh = await this.dbGet<string>("refresh_token");
    if (!refresh) {
      await this.logout();
      return null;
    }

    try {
      // Do not pass `{ access }`: OpenAuth then skips the request while the
      // access token is valid, so a forced refresh would return the token
      // the server just rejected.
      const refreshed = await this.openAuthClient.refresh(refresh);
      if (refreshed["err"]) {
        await this.logout();
        return null;
      }

      if (refreshed.tokens) {
        await this.saveTokens(refreshed.tokens);
        return refreshed.tokens.access;
      }

      return access;
    } catch (error) {
      // The refresh request itself failed, for example offline. The tokens
      // may still be good, so keep them and try again on the next call.
      console.warn("Token refresh failed; keeping the stored tokens", error);
      return access;
    }
  }

  /**
   * The signed-in user's ID, read from the stored access token without a
   * network request, or null for a guest. The signature is not checked here:
   * the browser cannot protect its own storage, and the sync server verifies
   * the token on every request.
   */
  async getStoredUserID(): Promise<string | null> {
    const access = await this.dbGet<string>("access_token");
    if (!access) {
      return null;
    }
    try {
      const payload = access.split(".")[1] ?? "";
      const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
      return extractUserSubjects(JSON.parse(json))?.userID ?? null;
    } catch {
      return null;
    }
  }

  /** Returns the authenticated account email without storing it in the browser. */
  async getUserEmail(accessToken?: string): Promise<string | null> {
    const token = accessToken ?? (await this.getToken());
    if (!token) {
      return null;
    }

    try {
      const response = await fetch(`${AUTH_URL}/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        return null;
      }

      const result: unknown = await response.json();
      if (typeof result !== "object" || result === null || !("email" in result)) {
        return null;
      }
      return typeof result.email === "string" ? result.email : null;
    } catch {
      return null;
    }
  }

  private async saveTokens(tokens: Tokens): Promise<void> {
    await this.dbSet("access_token", tokens.access);
    await this.dbSet("refresh_token", tokens.refresh);
    await this.dbSet("expires_at", Date.now() + tokens.expiresIn * 1000);
  }

  /**
   * Clears auth state and notifies listeners.
   */
  async logout(): Promise<void> {
    await this.dbClear();
    this.notifyListeners(false);
  }

  /**
   * Subscribe to auth state changes.
   * Returns an unsubscribe function.
   */
  onAuthChange(cb: AuthChangeCallback): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private notifyListeners(authenticated: boolean, broadcast = true) {
    if (broadcast) {
      try {
        window.localStorage.setItem("golf-auth-change", crypto.randomUUID());
      } catch (error) {
        console.warn("Could not notify other account tabs", error);
      }
    }
    for (const cb of this.listeners) {
      try {
        cb(authenticated);
      } catch (e) {
        console.error("Auth change listener error:", e);
      }
    }
  }

  // --- IndexedDB helpers ---
  private async openDb(): Promise<IDBDatabase> {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(TOKENS_STORE_NAME)) {
        request.result.createObjectStore(TOKENS_STORE_NAME);
      }
    };
    return promisifyIDBRequest(request);
  }

  private async dbGet<T>(key: string): Promise<T | undefined> {
    const db = await this.openDb();
    const request = db
      .transaction(TOKENS_STORE_NAME, "readonly")
      .objectStore(TOKENS_STORE_NAME)
      .get(key);
    return (await promisifyIDBRequest(request)) as T | undefined;
  }

  private async dbSet(key: string, value: unknown): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(TOKENS_STORE_NAME, "readwrite");
    tx.objectStore(TOKENS_STORE_NAME).put(value, key);
    await promisifyIDBTransaction(tx);
  }

  private async dbClear(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(TOKENS_STORE_NAME, "readwrite");
    tx.objectStore(TOKENS_STORE_NAME).clear();
    await promisifyIDBTransaction(tx);
  }
}

export const authClient = new AuthClient();

//  ------------------------------------------------------------------
//  Helpers
//  ------------------------------------------------------------------
function getCallbackParams(locationLike: Location): URLSearchParams {
  const query = new URLSearchParams(locationLike.search);
  if (query.has("code") || query.has("error")) {
    return query;
  }

  const hash = locationLike.hash.startsWith("#")
    ? locationLike.hash.slice(1)
    : locationLike.hash;
  return new URLSearchParams(hash);
}

function readChallenge(): Challenge | null {
  const raw = sessionStorage.getItem(CHALLENGE_KEY);
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as Challenge;
  } catch {
    return null;
  }
}

function extractUserSubjects(subject: unknown): UserSubjects | null {
  if (typeof subject !== "object" || subject === null) {
    return null;
  }

  const candidate = subject as {
    type?: unknown;
    properties?: unknown;
  };

  if (candidate.type !== "user") {
    return null;
  }
  if (typeof candidate.properties !== "object" || candidate.properties === null) {
    return null;
  }

  const properties = candidate.properties as { userID?: unknown };
  if (typeof properties.userID !== "string" || properties.userID.length === 0) {
    return null;
  }

  return properties as UserSubjects;
}
