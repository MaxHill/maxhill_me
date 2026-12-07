import { issuer } from "@openauthjs/openauth";
import { PasswordProvider } from "@openauthjs/openauth/provider/password";
import { PasswordUI } from "@openauthjs/openauth/ui/password";
import type { Database } from "bun:sqlite";
import { subjects } from "./subjects";
import { type Config, loadConfig } from "./config";
import { openDatabase, SqliteStorage, sweepExpired } from "./sqlite-storage";
import { getOrCreateUser } from "./user-database";
import { authRoutes } from "./auth-routes";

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

function buildIssuer(config: Config, db: Database) {
  return issuer({
    subjects,
    storage: SqliteStorage(db),
    providers: {
      password: PasswordProvider(
        PasswordUI({
          sendCode: async (email, code) => {
            await sendVerificationEmail(config, email, code);
          },
        }),
      ),
    },
    success: async (ctx, value) => {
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
  const fetchIssuer = (request: Request) => app.fetch(request);
  const server = Bun.serve({
    port: PORT,
    routes: authRoutes(db, config.issuer, fetchIssuer, resolveAllowedTokenOrigin),
    fetch: fetchIssuer,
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

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
