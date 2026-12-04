import { describe, expect, it } from "vitest";
import {
  normalizeSyncServerBaseUrl,
  normalizeSyncServerBaseUrlFromLegacySyncUrl,
  subscribeUrlFromBaseUrl,
  syncPostUrlFromBaseUrl,
} from "./endpoints.ts";

describe("sync endpoint derivation", () => {
  it("maps base URL to sync and subscribe endpoints", () => {
    expect(syncPostUrlFromBaseUrl("http://localhost:3001")).toEqual("http://localhost:3001/v3/sync");
    expect(subscribeUrlFromBaseUrl("http://localhost:3001", "golf", "client-1")).toEqual(
      "http://localhost:3001/subscribe/golf?clientId=client-1",
    );
  });

  it("handles trailing slash and path prefix", () => {
    expect(normalizeSyncServerBaseUrl("https://sync.example.com/prefix/")).toEqual(
      "https://sync.example.com/prefix",
    );
    expect(syncPostUrlFromBaseUrl("https://sync.example.com/prefix/")).toEqual(
      "https://sync.example.com/prefix/v3/sync",
    );
    expect(subscribeUrlFromBaseUrl("https://sync.example.com/prefix/", "golf", "client-1")).toEqual(
      "https://sync.example.com/prefix/subscribe/golf?clientId=client-1",
    );
  });

  it("normalizes legacy sync URL alias input back to server base", () => {
    expect(normalizeSyncServerBaseUrlFromLegacySyncUrl("https://sync.example.com/v3/sync")).toEqual(
      "https://sync.example.com",
    );
    expect(
      normalizeSyncServerBaseUrlFromLegacySyncUrl("https://sync.example.com/prefix/v3/sync/"),
    ).toEqual("https://sync.example.com/prefix");
  });

  it("encodes dbName and keeps clientId stable in subscribe URL", () => {
    expect(subscribeUrlFromBaseUrl("https://sync.example.com", "golf_special", "client-a.b")).toEqual(
      "https://sync.example.com/subscribe/golf_special?clientId=client-a.b",
    );
  });

  it("rejects query and hash fragments on base URL", () => {
    expect(() => normalizeSyncServerBaseUrl("https://sync.example.com?x=1")).toThrow(
      "sync server base URL must not include a query string",
    );
    expect(() => normalizeSyncServerBaseUrl("https://sync.example.com#frag")).toThrow(
      "sync server base URL must not include a hash fragment",
    );
  });
});
