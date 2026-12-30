import { expect, fixture, html, nextFrame } from "@open-wc/testing";
import "@maxhill/components/register-all";
import { TenantControls } from "../../shared/tenant-ui";
import { TenantData, type AppAuth } from "../../shared/tenant-data";
import { newDatabase, type CRDTDatabase } from "@maxhill/syncdb";

const originalFetch = globalThis.fetch;
const originalPath = location.pathname + location.search + location.hash;
const first = "10000000-0000-4000-8000-000000000001";
const second = "20000000-0000-4000-8000-000000000002";
afterEach(() => {
  globalThis.fetch = originalFetch;
  history.replaceState({}, "", originalPath);
});

async function menuFixture(
  tenants: { tenant_id: string; name: string; role: string }[],
  path = "/",
  source?: CRDTDatabase<any, any>,
) {
  history.replaceState({}, "", path);
  globalThis.fetch = (async () => Response.json(tenants)) as typeof fetch;
  const auth: AppAuth = {
    getStoredUserID: () => "reviewer",
    getToken: async () => "local-fixture",
    onAuthChange: () => () => {},
  };
  const unopened = async (): Promise<never> => {
    throw new Error("Navigation must not open data");
  };
  const data = new TenantData({
    auth,
    dbName: "work",
    eligible: source ? ["objects"] : [],
    guest: source ? async () => source : unopened,
    build: unopened,
  });
  const root = await fixture<HTMLElement>(
    html`<div><m-app-menu id="app-menu"></m-app-menu></div>`,
  );
  const prepared = await new TenantControls({ auth, data, issuer: location.origin }).prepare(
    path,
  );
  root.append(prepared.controls);
  return { root, controls: prepared.controls };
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
