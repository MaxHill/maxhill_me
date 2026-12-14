import { object, optional, string, url, pipe, parse, minLength, boolean } from "valibot"

const ConfigSchema = object({
  issuer: pipe(string(), url()),
  dbPath: pipe(string(), minLength(1)),
  resendApiKey: pipe(string(), minLength(1)),
  devLogin: boolean(),
  /** The tenant whose members may use the /admin routes. Unset: nobody. */
  adminTenantID: optional(pipe(string(), minLength(1))),
})

export type Config = ReturnType<typeof parseConfig>

/**
 * Read config from process.env. Prod: systemd's EnvironmentFile= populates
 * these before ExecStart=. Dev: source vps/auth/auth.dev.env, or run via
 * `bun --env-file=...`.
 *
 * DEV_LOGIN=true replaces email sign-in with a one-click dev account, so the
 * fuzzer can sign in. It only works with a localhost issuer.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = parseConfig({
    issuer: env.ISSUER,
    dbPath: env.DB_PATH,
    resendApiKey: env.RESEND_API_KEY,
    devLogin: env.DEV_LOGIN === "true",
    adminTenantID: env.ADMIN_TENANT_ID?.trim() || undefined,
  })
  if (config.devLogin && new URL(config.issuer).hostname !== "localhost") {
    throw new Error("DEV_LOGIN is only allowed with a localhost ISSUER")
  }
  return config
}

function parseConfig(raw: unknown) {
  return parse(ConfigSchema, raw)
}
