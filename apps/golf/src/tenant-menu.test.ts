import { expect, fixture, html, nextFrame, waitUntil } from "@open-wc/testing";
import "@maxhill/components/register-all";
import { TenantControls } from "../../shared/tenant-ui";
import { TenantData, type AppAuth } from "../../shared/tenant-data";
import { newDatabase, type CRDTDatabase } from "@maxhill/syncdb";
import { ControlledSync } from "./tenant-sync.fixture";

const originalFetch = globalThis.fetch;
const originalPath = location.pathname + location.search + location.hash;
const first = "10000000-0000-4000-8000-000000000001";
const second = "20000000-0000-4000-8000-000000000002";
const cleanups: Array<() => void> = [];
// Detach each fixture's observers before restoring navigation and fetch for the next browser case.
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) { cleanup(); }
  globalThis.fetch = originalFetch;
  history.replaceState({}, "", originalPath);
});

// Mount the menu with controlled membership, optional local data and disposable auth listeners.
async function menuFixture(
  tenants: { tenant_id: string; name: string; role: string }[],
  path = "/",
  source?: CRDTDatabase<any, any>,
  build?: (name: string) => Promise<CRDTDatabase<any, any>>,
) {
  history.replaceState({}, "", path);
  globalThis.fetch = (async () => Response.json(tenants)) as typeof fetch;
  const listeners = new Set<(value: boolean) => void>();
  const auth: AppAuth = {
    getStoredUserID: () => "reviewer",
    getToken: async () => "local-fixture",
    // Retain all auth listeners so tests exercise both data retirement and route invalidation.
    onAuthChange: (listener) => {
      listeners.add(listener);
      // Match the real auth disposer so ui.dispose() can stop receiving fixture account changes.
      return () => listeners.delete(listener);
    },
  };
  const unopened = async (): Promise<never> => {
    throw new Error("Navigation must not open data");
  };
  const data = new TenantData({
    auth,
    dbName: "work",
    eligible: source ? ["objects"] : [],
    guest: source ? async () => source : unopened,
    build: build ?? unopened,
  });
  const root = await fixture<HTMLElement>(
    html`<div><m-app-menu id="app-menu"></m-app-menu></div>`,
  );
  const ui = new TenantControls({ auth, data, issuer: location.origin });
  // Deliver the same auth change to the menu and data owners without replacing either fixture.
  const authChange = () => { for (const listener of listeners) { listener(false); } };
  // Release menu observers first, then stop any database effects opened by this browser case.
  cleanups.push(() => { ui.dispose(); authChange(); });
  const prepared = await ui.prepare(path);
  root.append(prepared.controls);
  return { root, controls: prepared.controls, data, ui, prepared, authChange };
}

it("switches workspaces on Enter and returns focus to Menu", async () => {
  const { root, controls } = await menuFixture([
    { tenant_id: first, name: "Club", role: "owner" },
    { tenant_id: second, name: "Club", role: "member" },
  ]);
  controls.querySelector<HTMLButtonElement>("button")!.click();
  await nextFrame();
  const list = root.querySelector<HTMLElement>('m-listbox[aria-label="Workspace"]')!;
  expect(document.activeElement).to.equal(list);
  expect(list.textContent).to.contain(first).and.to.contain(second);
  expect(list.querySelector('[value="local"]')).to.equal(null);
  expect(root.querySelector("[data-local-work]")!.hasAttribute("hidden")).to.equal(true);
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(location.pathname).to.equal("/");
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(location.pathname).to.equal(`/t/${second}`);
  expect(root.querySelector("m-popover-menu")!.matches(":popover-open")).to.equal(false);
  expect(document.activeElement).to.equal(root.querySelector("[data-menu-trigger]"));
});

it("routes signed-in local URLs through tenant selection", async () => {
  await menuFixture([{ tenant_id: first, name: "Personal", role: "owner" }], "/local");
  expect(location.pathname).to.equal(`/t/${first}`);
  const { controls } = await menuFixture([
    { tenant_id: first, name: "Personal", role: "owner" },
    { tenant_id: second, name: "Club", role: "member" },
  ], "/local/rounds");
  expect(controls.textContent).to.contain("Choose a workspace");
  expect(document.querySelector('[data-workspace] [value="local"]')).to.equal(null);
});

it("offers transfer only for retained pre-login objects, never as a workspace", async () => {
  const source = await newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(`menu-source-${crypto.randomUUID()}`).build().open();
  const tenants = [
    { tenant_id: first, name: "Personal", role: "owner" },
    { tenant_id: second, name: "Club", role: "member" },
  ];
  try {
    const empty = await menuFixture(tenants, `/t/${first}`, source);
    expect(empty.root.querySelector('[aria-controls$="-transfer"]')).to.equal(null);
    empty.root.remove();
    await source.table("objects").set("saved", { title: "Before login" });
    const retained = await menuFixture(tenants, `/t/${first}`, source);
    await waitUntil(() => !!retained.root.querySelector('[aria-controls$="-transfer"]'));
    expect(retained.root.querySelector('[aria-controls$="-transfer"]')?.textContent)
      .to.equal("Add local work…");
    expect(retained.root.querySelector('[data-workspace] [value="local"]')).to.equal(null);
    retained.root.querySelector<HTMLButtonElement>("[data-menu-trigger]")!.click();
    retained.root.querySelector<HTMLButtonElement>('[aria-controls$="-transfer"]')!.click();
    const form = retained.root.querySelector<HTMLFormElement>(".tenant-transfer")!;
    const destination = form.querySelector<HTMLElement>("m-listbox")!;
    expect(document.activeElement).to.equal(destination);
    expect(new FormData(form).get("tenantId")).to.equal(first);
    destination.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(new FormData(form).get("tenantId")).to.equal(first);
    destination.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(new FormData(form).get("tenantId")).to.equal(second);
    expect(form.checkValidity()).to.equal(true);
    expect(location.pathname).to.equal(`/t/${first}`);
    expect(await source.table("objects").get("saved"))
      .to.deep.equal({ _key: "saved", title: "Before login" });
    retained.root.remove();
    await source.table("objects").delete("saved");
    const removed = await menuFixture(tenants, `/t/${first}`, source);
    expect(removed.root.querySelector('[aria-controls$="-transfer"]')).to.equal(null);
  } finally {
    await source.close();
  }
});

it("keeps selected and keyboard-focused workspaces visible in a constrained menu", async () => {
  const tenants = Array.from({ length: 25 }, (_, index) => ({
    tenant_id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    name: `Workspace ${index + 1}`,
    role: "member",
  }));
  const { root } = await menuFixture(tenants, `/t/${tenants[24]!.tenant_id}`);
  const panel = root.querySelector<HTMLElement>("m-popover-menu")!;
  panel.style.maxHeight = "180px";
  root.querySelector<HTMLButtonElement>("[data-menu-trigger]")!.click();
  root.querySelector<HTMLButtonElement>("[data-workspace-trigger]")!.click();
  await nextFrame();
  const list = root.querySelector<HTMLElement>('m-listbox[aria-label="Workspace"]')!;
  const last = list.querySelector<HTMLElement>("m-option:last-child")!;
  expect(last.getBoundingClientRect().bottom).to.be.at.most(
    panel.getBoundingClientRect().bottom,
  );
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  await nextFrame();
  const local = list.querySelector<HTMLElement>("m-option")!;
  expect(local.getBoundingClientRect().top).to.be.at.least(panel.getBoundingClientRect().top);
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  await nextFrame();
  expect(last.getBoundingClientRect().bottom).to.be.at.most(
    panel.getBoundingClientRect().bottom,
  );
  expect(location.pathname).to.equal(`/t/${tenants[24]!.tenant_id}`);
});

// Route and auth changes must retire old controls even when the previous scope later recovers.
it("hands route freshness to the renderer and releases obsolete health subscriptions", async () => {
  let unavailable = true;
  const { ui, prepared, data, root, authChange } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
    { tenant_id: second, name: "Second", role: "member" },
  ], `/t/${first}`, undefined,
    // Give each scope real storage and an independently observed owner, without network IO.
    async (name) => {
      const database = newDatabase("work").addTable("objects", {})
        .withLocalDatabaseName(`${crypto.randomUUID()}:${name}`)
        .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: name })
        // Recovery makes a stale observer erase its old error, failing the assertion.
        .withCustomSync(new ControlledSync(async () => {
          if (unavailable) { throw new Error(`${name} offline`); }
          return { clientId: database.clientId, lastMutationID: 0 };
        })).build();
      return database;
    },
  );
  expect(prepared.isCurrent()).to.equal(true);
  await data.requestSync(first);
  expect(prepared.controls.textContent).to.contain(`${first}:work offline`);
  history.replaceState({}, "", `/t/${second}`);
  const current = await ui.prepare(`/t/${second}`);
  root.append(current.controls);
  expect(prepared.isCurrent()).to.equal(false);
  expect(current.controls.hidden).to.equal(true);
  const oldText = prepared.controls.textContent;
  unavailable = false;
  await data.requestSync(first);
  expect(prepared.controls.textContent).to.equal(oldText);
  expect(current.controls.textContent).not.to.contain("offline");
  unavailable = true;
  await data.requestSync(second);
  expect(current.controls.textContent).to.contain(`${second}:work offline`);
  authChange();
  expect(current.isCurrent()).to.equal(false);
  const retiredText = current.controls.textContent;
  await nextFrame();
  expect(current.controls.textContent).to.equal(retiredText);
  const callback = await ui.prepare("/callback");
  expect(callback.path).to.equal("/callback");
  ui.dispose();
  expect(callback.isCurrent()).to.equal(false);
});

// A delayed storage open belongs to its account, but sync demand belongs only to the live route.
it("retains late storage without starting background sync for an obsolete route", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const uploads: string[] = [];
  let opening = false;
  const { ui, data } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
    { tenant_id: second, name: "Second", role: "member" },
  ], "/callback", undefined, async (name) => {
    const database = newDatabase("work").addTable("objects", {})
      .withLocalDatabaseName(`${crypto.randomUUID()}:${name}`)
      .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: name })
      .withCustomSync(new ControlledSync(async (request) => {
        uploads.push(name);
        return { clientId: request.clientId, lastMutationID: request.clientLastMutationID };
      })).build();
    if (name.includes(first)) { opening = true; await held; }
    return database;
  });
  try {
    const old = await ui.prepare(`/t/${first}`);
    await waitUntil(() => opening);
    const current = await ui.prepare(`/t/${second}`);
    await waitUntil(() => uploads.some((name) => name.includes(second)));
    release();
    const late = await data.get(first);
    await nextFrame();
    expect(old.isCurrent()).to.equal(false);
    expect(current.isCurrent()).to.equal(true);
    expect(late.status.storage).to.equal("ready");
    expect(uploads.some((name) => name.includes(first))).to.equal(false);
    expect((await data.get(second)).status.storage).to.equal("ready");
  } finally { release(); }
});

// A successful upload fixes sync health, but does not make unreadable guest storage safe to ignore.
it("removes a recovered sync error without clearing an unreadable-source notice", async () => {
  let recovered = false;
  const { ui, data } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
  ], `/t/${first}`, undefined,
    // Keep a real local replica while controlling only its network outcome for this recovery case.
    async (name) => {
      const database = newDatabase("work").addTable("objects", {})
        .withLocalDatabaseName(`${crypto.randomUUID()}:${name}`)
        .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: name })
        // Fail before recovery and return the matching replica acknowledgement afterwards.
        .withCustomSync(new ControlledSync(async () => {
          if (!recovered) { throw new Error("sync unavailable"); }
          return { clientId: database.clientId, lastMutationID: 0 };
        })).build();
      return database;
    },
  );
  // Model a separate guest-source failure that must survive the tenant's successful upload.
  data.hasLocalWork = async () => { throw new Error("source unavailable"); };
  const prepared = await ui.prepare(`/t/${first}`);
  await data.requestSync(first);
  expect(prepared.controls.textContent).to.contain("source unavailable");
  expect(prepared.controls.textContent).to.contain("sync unavailable");
  recovered = true;
  await data.requestSync(first);
  expect(prepared.controls.textContent).to.contain("source unavailable");
  expect(prepared.controls.textContent).not.to.contain("sync unavailable");
});

// A membership lookup started under an older account must not redirect or replace newer controls.
it("does not publish or redirect an obsolete membership lookup", async () => {
  const { ui, root, authChange } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
    { tenant_id: second, name: "Second", role: "member" },
  ], `/t/${first}`);
  let complete!: (response: Response) => void;
  let requested = false;
  // Hold membership after the request starts so the account can change before its response arrives.
  globalThis.fetch = () => {
    requested = true;
    // Expose response delivery to reproduce the late successful lookup deterministically.
    return new Promise((resolve) => { complete = resolve; });
  };
  const pending = ui.prepare("/");
  // Invalidate only once the old preparation is genuinely waiting on membership.
  await waitUntil(() => requested);
  authChange();
  const callback = await ui.prepare("/callback");
  complete(Response.json([{ tenant_id: second, name: "Second", role: "member" }]));
  const stale = await pending;
  expect(stale.path).to.equal(null);
  expect(stale.isCurrent()).to.equal(false);
  expect(callback.isCurrent()).to.equal(true);
  expect(location.pathname).to.equal(`/t/${first}`);
  expect(root.querySelector("[data-workspace-trigger]")?.textContent).to.contain("First");
});

// Scheduler ownership must preserve offline explicit-URL admission and confirmed exclusion.
it("preserves offline explicit-tenant admission and confirmed-denial presentation", async () => {
  const { ui } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
  ], `/t/${first}`);
  // Simulate unavailable membership to distinguish offline uncertainty from a confirmed denial.
  globalThis.fetch = async () => { throw new Error("offline"); };
  const explicit = await ui.prepare(`/t/${first}/rounds`);
  expect(explicit.path).to.equal("/rounds");
  expect(explicit.controls.textContent).to.contain("offline");
  expect((await ui.prepare("/")).path).to.equal(null);
  // An authoritative empty membership response must still block the same explicit tenant URL.
  globalThis.fetch = async () => Response.json([]);
  const denied = await ui.prepare(`/t/${first}/rounds`);
  expect(denied.path).to.equal(null);
  expect(denied.controls.textContent).to.contain("Tenant access denied");
});

// A held guest read must not hold tenant admission or attach import actions to an obsolete route.
it("admits before guest inspection and ignores obsolete results", async () => {
  const { ui, data, root } = await menuFixture([
    { tenant_id: first, name: "First", role: "owner" },
  ], `/t/${first}`);
  let complete!: (value: boolean) => void;
  // Hold the guest read indefinitely until prepare has already returned an admitted route.
  data.hasLocalWork = () => new Promise((resolve) => { complete = resolve; });
  const prepared = await ui.prepare(`/t/${first}/rounds`);
  expect(prepared.path).to.equal("/rounds");
  expect(root.querySelector('[aria-controls$="-transfer"]')).to.equal(null);
  await ui.prepare("/callback");
  complete(true);
  await nextFrame();
  expect(prepared.isCurrent()).to.equal(false);
  expect(root.querySelector('[aria-controls$="-transfer"]')).to.equal(null);
});
