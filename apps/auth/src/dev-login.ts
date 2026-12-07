import { issuer } from "@openauthjs/openauth";
import { authRoutes } from "./auth-routes";
import { openDatabase, SqliteStorage } from "./sqlite-storage";
import { subjects } from "./subjects";
import { getOrCreateUser } from "./user-database";

const PORT = 3003;
const GOLF_ORIGIN = "http://localhost:8081";
const DEV_EMAIL = "bombadil@example.invalid";

function validateRequest(request: Request, issuerUrl: string): Response | undefined {
  const url = new URL(request.url);
  // The OCaml sync client sends Host: localhost (without the port) for JWKS.
  const isLocalJwks = request.method === "GET" && url.origin === "http://localhost" &&
    url.pathname === "/.well-known/jwks.json";
  // Do not let forwarded headers alter OpenAuth's discovery URL or token issuer.
  const hasForwardedOrigin = ["host", "port", "proto"].some(
    (name) => request.headers.has(`x-forwarded-${name}`),
  );
  if ((url.origin !== issuerUrl && !isLocalJwks) || hasForwardedOrigin) {
    return new Response(null, { status: 403 });
  }

  if (url.pathname === "/authorize" || url.pathname === "/authorize/") {
    const query = url.searchParams;
    // Validate before OpenAuth handles the request: its error handler can redirect.
    if (
      query.get("redirect_uri") !== `${GOLF_ORIGIN}/callback` ||
      query.get("client_id") !== "golf-app" ||
      query.get("response_type") !== "code" ||
      query.get("code_challenge_method") !== "S256" ||
      !query.get("code_challenge") || !query.get("state") ||
      (query.has("provider") && query.get("provider") !== "__dev")
    ) {
      return new Response("Expected a Golf fuzz authorization request with PKCE", {
        status: 400,
      });
    }
  }
}

// Separate entry point: the production binary builds index.ts, not this file.
export function startDevLogin(port = PORT) {
  // OpenAuth lets OPENAUTH_STORAGE override the adapter passed to issuer().
  if (process.env.NODE_ENV === "production" || process.env.OPENAUTH_STORAGE) {
    throw new Error("Dev login requires a non-production environment and isolated storage");
  }

  const db = openDatabase(":memory:");
  const app = issuer({
    subjects,
    storage: SqliteStorage(db),
    providers: {
      __dev: {
        type: "__dev",
        init(routes, ctx) {
          routes.get("/authorize", (c) => ctx.success(c, {}));
        },
      },
    },
    success: (ctx) => ctx.subject("user", { userID: getOrCreateUser(db, DEV_EMAIL) }),
  });

  const fetchIssuer = (request: Request): Response | Promise<Response> =>
    validateRequest(request, issuerUrl) ?? app.fetch(request);

  // Build the routes after binding so integration tests can use an ephemeral port.
  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: fetchIssuer });
  const issuerUrl = `http://localhost:${server.port}`;
  const allowGolf = (origin: string | null) => origin === GOLF_ORIGIN ? origin : null;
  server.reload({
    routes: authRoutes(db, issuerUrl, fetchIssuer, allowGolf),
    fetch: fetchIssuer,
  });

  return {
    issuerUrl,
    async stop() {
      await server.stop(true);
      db.close();
    },
  };
}

if (import.meta.main) {
  const { issuerUrl } = startDevLogin();
  console.log(`Dev-only Golf issuer at ${issuerUrl} (${DEV_EMAIL}; in-memory database)`);
}
