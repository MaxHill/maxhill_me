/**
 * Sign-in through auth.maxhill.me with OpenAuth (PKCE). Tokens live in
 * localStorage, so every tab of this origin shares one session.
 */
import { createClient, type Challenge, type Tokens } from "@openauthjs/openauth/client";
import { rememberReturnPath } from "../../shared/tenant-data";

const AUTH_URL = import.meta.env.VITE_AUTH_URL || "http://localhost:3002";
// The sync server lists this ID in AUTH_AUDIENCE.
const CLIENT_ID = "projects-app";
const REDIRECT_URI = `${window.location.origin}/callback`;
const CHALLENGE_KEY = "projects-auth-challenge";
const TOKENS_KEY = "projects-auth-tokens";

type StoredTokens = { access: string; refresh: string; expiresAt: number };

const client = createClient({ clientID: CLIENT_ID, issuer: AUTH_URL });
const listeners = new Set<(authenticated: boolean) => void>();

function readTokens(): StoredTokens | null {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? "null") as StoredTokens | null;
  } catch {
    return null;
  }
}

function saveTokens(tokens: Tokens): void {
  const stored: StoredTokens = {
    access: tokens.access,
    refresh: tokens.refresh,
    expiresAt: Date.now() + tokens.expiresIn * 1000,
  };
  localStorage.setItem(TOKENS_KEY, JSON.stringify(stored));
}

function notify(authenticated: boolean): void {
  for (const listener of listeners) {
    listener(authenticated);
  }
}

window.addEventListener("storage", (event) => {
  if (event.key === TOKENS_KEY) {
    notify(readTokens() !== null);
  }
});

export const authClient = {
  async authorize(): Promise<void> {
    rememberReturnPath();
    const result = await client.authorize(REDIRECT_URI, "code", { pkce: true });
    sessionStorage.setItem(CHALLENGE_KEY, JSON.stringify(result.challenge));
    window.location.href = result.url;
  },

  /** Exchange the code in the /callback URL for tokens. */
  async handleCallback(): Promise<void> {
    const parameters = new URLSearchParams(window.location.search);
    const code = parameters.get("code");
    const challenge = JSON.parse(
      sessionStorage.getItem(CHALLENGE_KEY) ?? "null",
    ) as Challenge | null;
    sessionStorage.removeItem(CHALLENGE_KEY);
    if (!code || !challenge?.verifier || parameters.get("state") !== challenge.state) {
      throw new Error(parameters.get("error") ?? "Invalid authorization callback");
    }
    const exchanged = await client.exchange(code, REDIRECT_URI, challenge.verifier);
    if (exchanged.err) {
      throw exchanged.err;
    }
    saveTokens(exchanged.tokens);
    notify(true);
  },

  /** A valid access token, refreshed when near expiry or forced, or null for a guest. */
  async getToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
    const tokens = readTokens();
    if (!tokens) {
      return null;
    }
    if (!options?.forceRefresh && Date.now() < tokens.expiresAt - 30_000) {
      return tokens.access;
    }
    try {
      const refreshed = await client.refresh(tokens.refresh);
      if (refreshed.err) {
        await authClient.logout();
        return null;
      }
      if (refreshed.tokens) {
        saveTokens(refreshed.tokens);
        return refreshed.tokens.access;
      }
      return tokens.access;
    } catch (error) {
      // Offline or the auth server is down: keep the tokens and retry later.
      console.warn("Token refresh failed; keeping the stored tokens", error);
      return tokens.access;
    }
  },

  /** The signed-in user's ID from the stored token, without a network request. */
  getStoredUserID(): string | null {
    const access = readTokens()?.access;
    if (!access) {
      return null;
    }
    try {
      const payload = (access.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
      const subject = JSON.parse(atob(payload)) as { properties?: { userID?: unknown } };
      const userID = subject.properties?.userID;
      return typeof userID === "string" && userID ? userID : null;
    } catch {
      return null;
    }
  },

  async logout(): Promise<void> {
    localStorage.removeItem(TOKENS_KEY);
    notify(false);
  },

  onAuthChange(listener: (authenticated: boolean) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
