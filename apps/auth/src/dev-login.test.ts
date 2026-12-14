import { expect, test } from "bun:test"
import { createClient } from "@openauthjs/openauth/client"
import { loadConfig } from "./config"
import { buildIssuer, DEV_LOGIN_EMAIL } from "./index"
import { openDatabase } from "./sqlite-storage"
import { subjects } from "./subjects"
import { getEmailForUser, tenantIDFor } from "./user-database"

const ISSUER = "http://localhost:3002"
const CALLBACK = "http://localhost:4173/callback"
const db = openDatabase(":memory:")

function issuerFor(devLogin: boolean) {
  const config = { issuer: ISSUER, dbPath: ":memory:", resendApiKey: "unused", devLogin }
  const app = buildIssuer(config, db)
  const fetchIssuer = async (input: string | URL, init?: RequestInit) =>
    await app.fetch(new Request(String(input), init))
  const client = createClient({ clientID: "golf-app", issuer: ISSUER, fetch: fetchIssuer })
  return { fetchIssuer, client }
}

test("DEV_LOGIN is refused unless the issuer is localhost", () => {
  const env = { DB_PATH: ":memory:", RESEND_API_KEY: "x", DEV_LOGIN: "true" }
  expect(() => loadConfig({ ...env, ISSUER: "https://auth.maxhill.me" })).toThrow("DEV_LOGIN")
  expect(loadConfig({ ...env, ISSUER: ISSUER }).devLogin).toBe(true)
})

test("dev login signs in the dev account without a form", async () => {
  const { fetchIssuer, client } = issuerFor(true)
  const { url, challenge } = await client.authorize(CALLBACK, "code", { pkce: true })

  const start = await fetchIssuer(url, { redirect: "manual" })
  expect(start.headers.get("location")).toBe("/__dev/authorize")
  const cookie = start.headers.get("set-cookie")?.split(";", 1)[0] ?? ""
  const signIn = await fetchIssuer(`${ISSUER}/__dev/authorize`, {
    headers: { cookie },
    redirect: "manual",
  })
  const code = new URL(signIn.headers.get("location") ?? "").searchParams.get("code") ?? ""

  const exchanged = await client.exchange(code, CALLBACK, challenge.verifier)
  if (exchanged.err) {
    throw exchanged.err
  }
  const verified = await client.verify(subjects, exchanged.tokens.access)
  if (verified.err) {
    throw verified.err
  }
  const userID = verified.subject.properties.userID
  expect(getEmailForUser(db, userID)).toBe(DEV_LOGIN_EMAIL)
  // The sync server keys data by the token's sub, and the admin endpoint
  // derives it from the user ID, so the two must agree.
  const encodedPayload = exchanged.tokens.access.split(".")[1] ?? ""
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString()) as { sub: string }
  expect(await tenantIDFor(userID)).toBe(payload.sub)
})

test("without DEV_LOGIN there is no dev route and sign-in asks for email", async () => {
  const { fetchIssuer, client } = issuerFor(false)
  const { url } = await client.authorize(CALLBACK, "code", { pkce: true })
  const start = await fetchIssuer(url, { redirect: "manual" })
  expect(start.headers.get("location")).toBe("/password/authorize")
  expect((await fetchIssuer(`${ISSUER}/__dev/authorize`, { redirect: "manual" })).status).toBe(404)
})
