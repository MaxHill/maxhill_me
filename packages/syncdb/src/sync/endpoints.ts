import { assertValidDbName } from "../dbName.ts";

const LEGACY_SYNC_SUFFIX_PATTERN = /\/(?:v\d+\/)?sync\/?$/;

function assertNoQueryOrHash(url: URL, name: string): void {
  if (url.search) {
    throw new Error(`${name} must not include a query string`);
  }
  if (url.hash) {
    throw new Error(`${name} must not include a hash fragment`);
  }
}

function normalizeAbsoluteUrl(rawUrl: string, name: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
  assertNoQueryOrHash(parsed, name);
  return parsed;
}

function trimTrailingSlash(pathname: string): string {
  return pathname.replace(/\/+$/, "");
}

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function formatBaseUrl(parsed: URL): string {
  const normalizedPath = trimTrailingSlash(parsed.pathname);
  if (!normalizedPath) {
    return parsed.origin;
  }
  return `${parsed.origin}${normalizedPath}`;
}

export function normalizeSyncServerBaseUrl(baseUrl: string): string {
  const parsed = normalizeAbsoluteUrl(baseUrl, "sync server base URL");
  parsed.search = "";
  parsed.hash = "";
  return formatBaseUrl(parsed);
}

export function normalizeSyncServerBaseUrlFromLegacySyncUrl(syncUrl: string): string {
  const parsed = normalizeAbsoluteUrl(syncUrl, "sync remote URL");
  const withoutLegacySuffix = parsed.pathname.replace(LEGACY_SYNC_SUFFIX_PATTERN, "");
  parsed.pathname = withoutLegacySuffix || "/";
  parsed.search = "";
  parsed.hash = "";
  return formatBaseUrl(parsed);
}

export function syncPostUrlFromBaseUrl(baseUrl: string): string {
  const normalizedBaseUrl = normalizeSyncServerBaseUrl(baseUrl);
  return new URL("v3/sync", withTrailingSlash(normalizedBaseUrl)).toString();
}

export function subscribeUrlFromBaseUrl(baseUrl: string, dbName: string, clientId: string): string {
  assertValidDbName(dbName);
  const normalizedBaseUrl = normalizeSyncServerBaseUrl(baseUrl);
  const url = new URL(
    `subscribe/${encodeURIComponent(dbName)}`,
    withTrailingSlash(normalizedBaseUrl),
  );
  url.searchParams.set("clientId", clientId);
  return url.toString();
}
