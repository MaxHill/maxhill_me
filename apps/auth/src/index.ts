import { issuer } from "@openauthjs/openauth";
import type { Provider } from "@openauthjs/openauth/provider/provider";
import { PasswordProvider } from "@openauthjs/openauth/provider/password";
import type { Database } from "bun:sqlite";
import { subjects } from "./subjects";
import { type Config, loadConfig } from "./config";
import { openDatabase, SqliteStorage, sweepExpired } from "./sqlite-storage";
import { getOrCreateUser, routes as userRoutes } from "./user-database";
import { assetRoutes } from "./ui/assets";
import { PasswordPages } from "./ui/pages";

const PORT = 3002;
const EMAIL_FROM = "auth@maxhill.me";
const TOKEN_CORS_ALLOWED_SUFFIX = "maxhill.me";

function resolveAllowedTokenOrigin(origin: string | null): string | null {
  if (!origin) {
    return null;
  }

  try {
    const url = new URL(origin);
    const { hostname, protocol } = url;
    if (protocol === "http:" && hostname === "localhost") {
      return origin;
    }
    if (protocol !== "https:") {
      return null;
    }
    if (
      hostname === TOKEN_CORS_ALLOWED_SUFFIX ||
      hostname.endsWith(`.${TOKEN_CORS_ALLOWED_SUFFIX}`)
    ) {
      return origin;
    }
    return null;
  } catch {
    return null;
  }
}

function tokenCorsHeaders(origin: string | null): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    Vary: "Origin",
  });

  const allowedOrigin = resolveAllowedTokenOrigin(origin);
  if (allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }

  return headers;
}

async function sendVerificationEmail(config: Config, email: string, code: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: email,
      subject: "Your maxhill.me verification code",
      text: `Your verification code is: ${code}\n\nIt expires shortly. ` +
        "If you did not request this, ignore this email.",
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`resend send failed (${res.status}): ${body}`);
  }
}

/** The account every dev sign-in uses (see DEV_LOGIN in config.ts). */
export const DEV_LOGIN_EMAIL = "dev@example.invalid";

// With one provider, OpenAuth's /authorize redirects straight to
// /__dev/authorize, which signs in DEV_LOGIN_EMAIL without a form.
const devLoginProvider = {
  type: "__dev",
  init(routes, ctx) {
    routes.get("/authorize", (c) => ctx.success(c, {}));
  },
} satisfies Provider<Record<string, never>>;

export function buildIssuer(config: Config, db: Database) {
  const passwordProvider = PasswordProvider(
    PasswordPages({
      sendCode: async (email, code) => {
        await sendVerificationEmail(config, email, code);
      },
    }),
  );
  return issuer({
    subjects,
    storage: SqliteStorage(db),
    providers: config.devLogin
      ? { __dev: devLoginProvider }
      : { password: passwordProvider },
    success: async (ctx, value) => {
      if (value.provider === "__dev" && config.devLogin) {
        return ctx.subject("user", { userID: getOrCreateUser(db, DEV_LOGIN_EMAIL) });
      }
      if (value.provider === "password") {
        const userID = getOrCreateUser(db, value.email);
        return ctx.subject("user", { userID });
      }
      throw new Error("Invalid provider");
    },
  });
}

function usage(): never {
  console.error("usage: auth-exe <run|sweep>");
  process.exit(2);
}

async function main() {
  const [subcommand] = process.argv.slice(2);
  if (!subcommand) {
    usage();
  }

  const config = loadConfig();
  const db = openDatabase(config.dbPath);

  if (subcommand === "sweep") {
    const n = sweepExpired(db);
    console.log(`swept ${n} expired row(s)`);
    db.close();
    return;
  }

  if (subcommand !== "run") {
    usage();
  }

  const app = buildIssuer(config, db);
  const server = Bun.serve({
    port: PORT,
    routes: {
      ...assetRoutes(),
      ...userRoutes(db, config, tokenCorsHeaders),
      "/token": {
        OPTIONS: (request) => {
          const headers = tokenCorsHeaders(request.headers.get("origin"));
          if (!headers.has("Access-Control-Allow-Origin")) {
            return new Response(null, { status: 403, headers });
          }
          return new Response(null, { status: 204, headers });
        },
        POST: async (request) => {
          const response = await app.fetch(request);
          const headers = new Headers(response.headers);
          const cors = tokenCorsHeaders(request.headers.get("origin"));
          cors.forEach((value, key) => headers.set(key, value));
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
      },
    },
    // This is a fallback route that catches all other endpoints and sends
    // them to open-auth's handlers.
    fetch: (request) => app.fetch(request),
  });
  console.log(`auth listening on http://localhost:${server.port} (issuer=${config.issuer})`);

  const shutdown = async (signal: string) => {
    console.log(`received ${signal}, shutting down`);
    await server.stop();
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => {
    shutdown("SIGTERM").catch(console.error);
  });
  process.on("SIGINT", () => {
    shutdown("SIGINT").catch(console.error);
  });
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
