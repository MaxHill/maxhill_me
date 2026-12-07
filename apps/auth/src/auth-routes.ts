import type { Database } from "bun:sqlite";
import { routes as userRoutes } from "./user-database";

export function authRoutes(
  db: Database,
  issuer: string,
  fetchIssuer: (request: Request) => Response | Promise<Response>,
  resolveAllowedOrigin: (origin: string | null) => string | null,
) {
  function corsHeaders(origin: string | null): Headers {
    const headers = new Headers({
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      Vary: "Origin",
    });

    const allowedOrigin = resolveAllowedOrigin(origin);
    if (allowedOrigin) {
      headers.set("Access-Control-Allow-Origin", allowedOrigin);
      headers.set("Access-Control-Allow-Credentials", "true");
    }
    return headers;
  }

  return {
    ...userRoutes(db, issuer, corsHeaders),
    "/token": {
      OPTIONS: (request: Request) => {
        const headers = corsHeaders(request.headers.get("origin"));
        return new Response(null, {
          status: headers.has("Access-Control-Allow-Origin") ? 204 : 403,
          headers,
        });
      },
      POST: async (request: Request) => {
        const response = await fetchIssuer(request);
        const headers = new Headers(response.headers);
        // OpenAuth's wildcard CORS header must not survive our origin check.
        headers.delete("Access-Control-Allow-Origin");
        corsHeaders(request.headers.get("origin")).forEach((value, key) => {
          headers.set(key, value);
        });
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },
    },
  };
}
