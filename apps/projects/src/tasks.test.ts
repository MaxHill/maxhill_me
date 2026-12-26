import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let browser: Browser;
let url: string;

async function selectStatus(page: Page, value: "Todo" | "Done") {
  await pick(page.locator("m-task-page").getByRole("button", { name: "Status" }), value);
  await page.locator("input[name=title]:visible").first().focus();
}

async function pick(button: Locator, value: string) {
  const page = button.page();
  await button.click();
  await page.locator("m-popover-menu:popover-open").getByRole("option", {
    name: value, exact: true,
  }).click();
}

it("shows all tasks and scopes projects without losing assignments or metadata", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await page.getByLabel("New task title").fill("Global note");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Website launch");
    await page.getByText("Add description", { exact: true }).click();
    await page.getByLabel("Project description (optional)").fill("Prepare the next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Website launch", exact: true }).waitFor();
    const projectPath = new URL(page.url()).pathname;
    expect(await page.locator("#app h1").count()).toBe(1);
    await page.getByLabel("New task title").fill("Retained task draft");
    await page.getByText("Project details", { exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Website relaunch");
    await page.getByLabel("Project description (optional)").fill("Updated scope");
    await page.getByRole("heading", { name: "Website relaunch", exact: true }).waitFor();
    await expect.poll(() => page.getByLabel("New task title").isVisible()).toBe(false);
    await page.getByText("Project details", { exact: true }).click();
    expect(await page.getByLabel("Project title (required)").isVisible()).toBe(false);
    expect(await page.getByLabel("New task title").inputValue()).toBe("Retained task draft");
    await page.getByLabel("New task title").fill("Publish site");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Publish site", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Global note", exact: true }).count()).toBe(0);
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    await page.getByRole("link", { name: "Publish site", exact: true }).waitFor();
    expect(await page.locator(".task-row").filter({ hasText: "Publish site" })
      .locator(".task-project").textContent()).toContain("Website relaunch");
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await expect.poll(() => page.getByLabel("New task title").isVisible()).toBe(false);
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("heading", { name: "All tasks", exact: true }).waitFor();
    expect(await page.getByLabel("New task title").isVisible()).toBe(true);
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await pick(page.locator("m-task-page").getByRole("button", { name: "Project" }),
      "Website relaunch");
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Project: Website relaunch. Saved on this device.");
    await page.goto(new URL(projectPath, url).href);
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    await page.getByText("Project details", { exact: true }).click();
    expect(await page.getByLabel("Project description (optional)").inputValue())
      .toBe("Updated scope");
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await pick(page.locator("m-task-page").getByRole("button", { name: "Project" }), "No project");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("button", { name: "Mark Global note done" }).click();
    await page.getByRole("button", { name: /Show completed/ }).waitFor();
    expect(await page.getByRole("link", { name: "Global note", exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: /Show completed/ }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.reload();
    await page.getByRole("button", { name: /Show completed/ }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    await page.getByRole("button", { name: "Mark Global note todo" }).click();
    await page.locator('[data-status="todo"] .task-link').filter({ hasText: "Global note" })
      .waitFor();
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    await expect.poll(() => page.locator(".project-progress > span").textContent())
      .toBe("0 / 1 done");
  } finally { await context.close(); }
}, 30_000);

beforeAll(async () => {
  server = await createServer({ server: { port: 0, host: "localhost" } });
  await server.listen();
  url = server.resolvedUrls!.local[0]!;
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

it("keeps global and project fragments searchable, editable and restorable", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await page.getByRole("link", { name: "Fragments", exact: true }).click();
    await page.locator(".fragment-composer summary").click();
    await page.getByLabel("New fragment", { exact: true }).fill("Global feedback about colors");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Global feedback about colors").waitFor();
    expect(await page.getByLabel("New fragment", { exact: true }).inputValue()).toBe("");
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Launch plan");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Launch plan", exact: true }).waitFor();
    await page.locator(".fragment-composer summary").click();
    await page.getByLabel("New fragment", { exact: true }).fill("Add keyboard shortcuts");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Add keyboard shortcuts").waitFor();
    expect(await page.getByText("Global feedback about colors").count()).toBe(0);
    await page.getByRole("link", { name: "Fragments", exact: true }).click();
    await page.getByText("Global feedback about colors").waitFor();
    await page.getByLabel("Search fragments").fill("keyboard");
    await expect.poll(() => page.getByText("Global feedback about colors").isVisible()).toBe(false);
    expect(await page.getByText("Add keyboard shortcuts").isVisible()).toBe(true);
    await page.getByLabel("Search fragments").fill("");
    await pick(page.getByRole("button", { name: "Fragment project filter" }), "No project");
    expect(await page.getByText("Add keyboard shortcuts").count()).toBe(0);
    await pick(page.getByRole("button", { name: "Fragment project filter" }), "All projects");
    await page.locator(".fragment-row").filter({ hasText: "Add keyboard shortcuts" })
      .getByRole("button", { name: "Edit" }).click();
    const row = page.locator(".fragment-row").filter({ has: page.getByLabel("Fragment text") });
    expect(await row.getByRole("button", { name: "Fragment project" }).textContent())
      .toContain("Launch plan");
    await page.getByLabel("Fragment text").fill("Add accessible shortcuts");
    await expect.poll(() => row.locator("[data-edit-status]").textContent()).toContain("Saved");
    await row.getByRole("button", { name: "Done editing" }).click();
    await page.getByText("Add accessible shortcuts").waitFor();
    await page.locator(".fragment-row").filter({ hasText: "Add accessible shortcuts" })
      .getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => page.getByText("Add accessible shortcuts").count()).toBe(0);
    await pick(page.getByRole("button", { name: "Fragment archive filter" }), "Archived");
    await page.getByText("Add accessible shortcuts").waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Fragment archive filter" }).waitFor();
    expect(await page.getByText("Add accessible shortcuts").count()).toBe(0);
    await pick(page.getByRole("button", { name: "Fragment archive filter" }), "Archived");
    await page.locator(".fragment-row").filter({ hasText: "Add accessible shortcuts" })
      .getByRole("button", { name: "Restore" }).click();
    await pick(page.getByRole("button", { name: "Fragment archive filter" }), "Active");
    await page.getByText("Add accessible shortcuts").waitFor();
    await page.getByRole("link", { name: "Launch plan", exact: true }).click();
    await page.getByText("Add accessible shortcuts").waitFor();
    await page.getByLabel("New task title").fill("Existing task flow");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Existing task flow" }).waitFor();
    await page.getByRole("button", { name: "Mark Existing task flow done" }).click();
    await page.getByRole("button", { name: /Show completed/ }).waitFor();
    expect(await page.getByRole("link", { name: "Existing task flow" }).count()).toBe(0);
    await page.getByRole("button", { name: /Show completed/ }).click();
    await page.getByRole("button", { name: "Mark Existing task flow todo" }).click();
    await page.getByRole("link", { name: "Existing task flow" }).waitFor();
  } finally { await context.close(); }
}, 30_000);

it("retains invalid and failed fragment edits until they can be saved", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/fragments", url).href);
    await page.getByRole("button", { name: "New fragment", exact: true }).click();
    await page.getByLabel("New fragment", { exact: true }).fill("Original fragment");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Original fragment").waitFor();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const text = page.getByLabel("Fragment text");
    const status = page.locator("[data-edit-status]");
    await text.fill("   ");
    await text.blur();
    await expect.poll(() => status.textContent()).toContain("previous text is retained");
    await page.reload();
    await expect.poll(() => text.inputValue()).toBe("   ");
    await text.fill("Changed fragment");
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.reload();
    await page.getByText("Changed fragment").waitFor();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...parameters: Parameters<IDBObjectStore["put"]>) {
        if (sessionStorage.getItem("fail-fragment")) { throw new Error("Storage unavailable"); }
        return put.apply(this, parameters);
      };
      sessionStorage.setItem("fail-fragment", "yes");
    });
    await text.fill("Draft after failure");
    await expect.poll(() => status.textContent()).toContain("Could not save fragment");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("link", { name: "Fragments", exact: true }).click();
    expect(await text.inputValue()).toBe("Draft after failure");
    await page.reload();
    await expect.poll(() => text.inputValue()).toBe("Draft after failure");
    await page.evaluate(() => sessionStorage.removeItem("fail-fragment"));
    await page.getByRole("button", { name: "Retry saving" }).click();
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.getByRole("button", { name: "Done editing" }).click();
    await page.reload();
    await page.getByText("Draft after failure").waitFor();
  } finally { await context.close(); }
}, 30_000);

it("distinguishes empty and search results and supports keyboard and touch pickers", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/fragments", url).href);
    await page.locator('m-empty-state[slot="initial"]').waitFor();
    expect(await page.locator('m-empty-state[slot="initial"]').getAttribute("message"))
      .toContain("No fragments yet");
    await page.getByRole("button", { name: "New fragment", exact: true }).tap();
    await page.getByLabel("New fragment", { exact: true }).fill("Visible idea");
    await page.getByRole("button", { name: "Add fragment" }).tap();
    await page.getByText("Visible idea").waitFor();
    await page.getByLabel("Search fragments").fill("not present");
    await page.getByRole("button", { name: "Clear search and filters" }).waitFor();
    await page.getByRole("button", { name: "Clear search and filters" }).tap();
    await page.getByText("Visible idea").waitFor();
    const archive = page.getByRole("button", { name: "Fragment archive filter" });
    await archive.focus();
    await page.keyboard.press("Enter");
    await page.locator("m-popover-menu:popover-open m-listbox").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(() => archive.textContent()).toContain("Archived");
    await page.getByRole("button", { name: "Show all fragments" }).tap();
    await page.getByText("Visible idea").waitFor();
  } finally { await context.close(); }
}, 30_000);

it.each([false, true])("confirms deletion and returns to its view (%s)", async (assigned) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(url);
    if (assigned) {
      await page.getByRole("link", { name: "Manage projects", exact: true }).click();
      await page.getByLabel("Project title (required)").fill("Keep this project");
      await page.getByRole("button", { name: "Create project", exact: true }).click();
      await page.getByRole("heading", { name: "Keep this project", exact: true }).waitFor();
    }
    const returnPath = new URL(page.url()).pathname;
    await page.getByLabel("New task title").fill("Remove this task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByRole("link", { name: "Remove this task", exact: true }).click();
    const taskPath = page.url();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...parameters: Parameters<IDBObjectStore["put"]>) {
        if (sessionStorage.getItem("fail-delete")) { throw new Error("Storage unavailable"); }
        return put.apply(this, parameters);
      };
    });
    page.once("dialog", (dialog) => void dialog.dismiss());
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    expect(await page.getByLabel("Title (required)").inputValue()).toBe("Remove this task");
    await page.getByLabel("Title (required)").fill("Edited before deletion");
    await page.evaluate(() => sessionStorage.setItem("fail-delete", "true"));
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Could not delete task");
    expect(await page.getByLabel("Title (required)").inputValue()).toBe("Edited before deletion");
    expect(page.url()).toBe(taskPath);
    await page.evaluate(() => sessionStorage.removeItem("fail-delete"));
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete task", exact: true }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(returnPath);
    await page.reload();
    expect(await page.getByRole("link", { name: "Edited before deletion", exact: true }).count())
      .toBe(0);
    await page.goto(taskPath);
    await page.getByRole("heading", { name: "Task not found", exact: true }).waitFor();
  } finally { await context.close(); }
}, 30_000);

it("opens mobile navigation as a modal drawer and restores focus on dismissal", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true, reducedMotion: "no-preference" });
  const page = await context.newPage();
  try {
    await page.goto(url);
    await page.getByLabel("New task title").fill("Keep this draft");
    const toggle = page.getByRole("button", { name: "Open navigation", exact: true });
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    expect(await drawer.isVisible()).toBe(false);
    await toggle.tap();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await drawer.evaluate((el) => el.matches(":modal"))).toBe(true);
    expect(await drawer.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await page.getByRole("button", { name: "Close navigation" })
      .evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    expect(await drawer.isVisible()).toBe(false);
    expect(await page.locator(".navigation-drawer")
      .evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(true);
    await toggle.tap();
    await page.mouse.click(370, 400);
    expect(await drawer.isVisible()).toBe(false);
    await toggle.tap();
    await page.getByRole("button", { name: "Close navigation" }).tap();
    expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(true);
    await toggle.tap();
    await drawer.getByRole("link", { name: "Manage projects", exact: true }).tap();
    await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
    expect(await drawer.isVisible()).toBe(false);
    expect(await page.getByLabel("New task title").inputValue()).toBe("Keep this draft");
    expect(await page.locator("m-task-add").count()).toBe(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => drawer.isVisible()).toBe(true);
    expect(await drawer.evaluate((el) => el.matches(":modal"))).toBe(false);
  } finally { await context.close(); }
});

it("makes project creation progressive and keeps navigation and editing clear", async () => {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/projects", url).href);
    const title = page.getByLabel("Project title (required)");
    expect(await page.getByLabel("Project description (optional)").isVisible()).toBe(false);
    await title.fill("   ");
    await title.press("Enter");
    expect(await title.evaluate((input) => (input as HTMLInputElement).validationMessage))
      .toBe("Enter a project title.");
    await title.fill("Launch");
    await title.press("Enter");
    await page.getByRole("heading", { name: "Launch", exact: true }).waitFor();
    expect(await page.locator("#app h1").count()).toBe(1);
    expect(await title.isVisible()).toBe(false);
    await page.getByText("Project details", { exact: true }).click();
    await title.fill("Launch revised");
    await title.press("Enter");
    await page.getByRole("heading", { name: "Launch revised", exact: true }).waitFor();
    expect(await page.title()).toBe("Launch revised · Projects");
    await title.fill("");
    await page.getByLabel("Project description (optional)").focus();
    await expect.poll(() => page.locator("m-projects-page > .page > .save-status").textContent())
      .toContain("previous title is retained");
    await page.reload();
    await page.getByText("Project details", { exact: true }).click();
    expect(await title.inputValue()).toBe("Launch revised");
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await expect.poll(() => page.locator("#app h1").evaluate((h1) =>
      h1 === document.activeElement && h1.textContent === "All tasks")).toBe(true);
    await page.goBack();
    await expect.poll(() => page.locator("#app h1").evaluate((h1) =>
      h1 === document.activeElement && h1.textContent === "Launch revised")).toBe(true);
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    const add = page.getByRole("button", { name: "New project", exact: true });
    expect(await add.getAttribute("aria-expanded")).toBe("false");
    await add.click();
    expect(await title.evaluate((input) => input === document.activeElement)).toBe(true);
    await title.fill("Project draft");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    expect(await add.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await title.isVisible()).toBe(false);
    await add.click();
    expect(await title.inputValue()).toBe("Project draft");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    expect(await page.locator("m-task-add").count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
  } finally { await context.close(); }
}, 30_000);

it("keeps failed task edits and restores unsaved status and project choices", async () => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const probe = globalThis as typeof globalThis & { failNextWrite: boolean };
    probe.failNextWrite = false;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore,
      ...parameters: Parameters<IDBObjectStore["put"]>) {
      if (probe.failNextWrite) {
        probe.failNextWrite = false;
        throw new DOMException("Storage is full", "QuotaExceededError");
      }
      return put.apply(this, parameters);
    };
  });
  const page = await context.newPage();
  const fail = () => page.evaluate(() => {
    (globalThis as typeof globalThis & { failNextWrite: boolean }).failNextWrite = true;
  });
  try {
    await page.goto(new URL("/projects", url).href);
    await page.getByLabel("Project title (required)").fill("Safe project");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Safe project", exact: true }).waitFor();
    await page.getByLabel("New task title").fill("Safe task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByRole("link", { name: "Safe task", exact: true }).click();
    const status = page.locator("m-task-page .save-status");
    const project = page.locator("m-task-page").getByRole("button", { name: "Project" });
    await fail();
    await selectStatus(page, "Done");
    await expect.poll(() => status.textContent()).toContain("Could not change status");
    expect(await page.getByRole("button", { name: "Status" }).textContent()).toContain("Todo");
    await fail();
    await pick(project, "No project");
    await expect.poll(() => status.textContent()).toContain("Could not move task");
    expect(await project.textContent()).toContain("Safe project");
    const title = page.getByLabel("Title (required)");
    await fail();
    await title.fill("Unsaved draft");
    await expect.poll(() => status.textContent()).toContain("Your edit is still in the form");
    expect(await title.inputValue()).toBe("Unsaved draft");
    await title.fill("Retried draft");
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.reload();
    expect(await title.inputValue()).toBe("Retried draft");
    expect(await project.textContent()).toContain("Safe project");
    expect(await page.getByRole("button", { name: "Status" }).textContent()).toContain("Todo");
  } finally { await context.close(); }
}, 30_000);

it.each([
  ["/", "Reload tasks"], ["/projects", "Reload projects"], ["/tasks/missing", "Reload task"],
])("recovers from unavailable storage on %s", async (path, reloadLabel) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    if (sessionStorage.getItem("allow-storage")) { return; }
    indexedDB.open = () => { throw new DOMException("Storage unavailable", "SecurityError"); };
  });
  const page = await context.newPage();
  try {
    await page.goto(new URL(path, url).href);
    const reload = page.getByRole("button", { name: reloadLabel, exact: true });
    await reload.waitFor();
    const content = page.locator("m-task-page,m-tasks-page,m-projects-page").first();
    expect(await content.textContent()).toContain("Your local data has not been changed");
    expect(await content.textContent()).not.toContain("Opening");
    await page.evaluate(() => sessionStorage.setItem("allow-storage", "true"));
    await reload.click();
    await page.locator("m-task-add button[type=submit]:not([disabled])")
      .waitFor({ state: "attached" });
    expect(await reload.count()).toBe(0);
  } finally { await context.close(); }
});

it("keeps one add bar, preserves drafts and creates selected-project or global tasks", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    const title = page.getByLabel("New task title");
    const details = page.getByRole("button", { name: "Task details", exact: true });
    expect(await details.getAttribute("aria-expanded")).toBe("false");
    await title.fill("Quick global");
    await title.press("Enter");
    await page.getByRole("link", { name: "Quick global", exact: true }).waitFor();
    expect(await title.inputValue()).toBe("");
    expect(await title.evaluate((input) => input === document.activeElement)).toBe(true);
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Next release", exact: true }).waitFor();
    await details.click();
    const project = page.locator("m-task-add").getByRole("button", { name: "Project" });
    expect(await project.textContent()).toContain("Next release");
    await pick(project, "No project");
    await title.fill("Global from project");
    await page.locator("m-task-add textarea").fill("First line\nSecond line");
    await title.press("Escape");
    expect(await details.getAttribute("aria-expanded")).toBe("false");
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    expect(await page.locator("m-task-add").count()).toBe(1);
    expect(await title.inputValue()).toBe("Global from project");
    await details.click();
    expect(await page.locator("m-task-add textarea").inputValue()).toBe("First line\nSecond line");
    expect(await project.textContent()).toContain("No project");
    await page.locator("m-task-add textarea").press("Control+Enter");
    await expect.poll(() => title.inputValue()).toBe("");
    await details.click();
    await pick(project, "Next release");
    await title.fill("Selected project task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await expect.poll(() => title.inputValue()).toBe("");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global from project" }).waitFor();
    await page.getByRole("link", { name: "Selected project task" }).waitFor();
    await page.getByRole("link", { name: "Global from project" }).click();
    expect(await page.locator("m-task-page textarea").inputValue()).toBe("First line\nSecond line");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("link", { name: "Manage projects", exact: true }).click();
    await page.locator(".project-list").getByRole("link", { name: "Next release" }).click();
    await page.getByRole("link", { name: "Selected project task", exact: true }).waitFor();
  } finally { await context.close(); }
}, 30_000);

it.each([false, true])("hides quick-add during other forms and preserves its draft (%s)",
  async (mobile) => {
  const context = await browser.newContext({ viewport: mobile
    ? { width: 390, height: 430 } : { width: 1280, height: 720 },
    isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  const navigate = async (name: string) => {
    if (mobile) { await page.getByRole("button", { name: "Open navigation" }).click(); }
    await page.getByRole("link", { name, exact: true }).click();
  };
  try {
    await page.goto(url);
    const bar = page.locator("m-task-add");
    const title = page.getByLabel("New task title");
    await title.fill("Draft stays here");
    await navigate("Manage projects");
    await page.getByLabel("Project title (required)").waitFor();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByLabel("Project title (required)").fill("Project one");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Project one" }).waitFor();
    await expect.poll(() => bar.isVisible()).toBe(true);
    expect(await title.inputValue()).toBe("Draft stays here");
    await page.getByText("Project details", { exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByText("Project details", { exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(true);
    await navigate("Manage projects");
    await page.getByRole("button", { name: "New project", exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(true);
    expect(await title.inputValue()).toBe("Draft stays here");
    await navigate("Fragments");
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByRole("button", { name: "New fragment", exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByLabel("New fragment", { exact: true }).fill("Idea");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Idea", { exact: true }).waitFor();
    await page.locator(".fragment-composer summary").click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await page.getByRole("button", { name: "Done editing" }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    expect(await title.inputValue()).toBe("Draft stays here");
    await navigate("All tasks");
    await expect.poll(() => bar.isVisible()).toBe(true);
    expect(await title.inputValue()).toBe("Draft stays here");
    await title.fill("Existing task");
    await title.press("Enter");
    await page.getByRole("link", { name: "Existing task", exact: true }).click();
    await expect.poll(() => bar.isVisible()).toBe(false);
    await navigate("All tasks");
    await expect.poll(() => bar.isVisible()).toBe(true);
  } finally { await context.close(); }
}, 30_000);

it("keeps mobile content reachable above resized and overlay keyboard viewports", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const title = page.getByLabel("New task title");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
    expect(await page.locator("m-task-add").evaluate((bar) => getComputedStyle(bar).paddingBottom))
      .toBe("34px");
    for (let index = 0; index < 12; index++) {
      await title.fill(`Mobile task ${index}`);
      await title.press("Enter");
      await page.getByRole("link", { name: `Mobile task ${index}`, exact: true }).waitFor();
    }
    await page.getByRole("button", { name: "Task details", exact: true }).tap();
    await page.setViewportSize({ width: 390, height: 430 });
    const details = page.locator("#task-add-details");
    expect(await page.locator("m-task-add").evaluate((bar) =>
      parseFloat(getComputedStyle(bar).zIndex) > parseFloat(getComputedStyle(
        document.querySelector(".main-menu")!).zIndex))).toBe(true);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, bottom: 0 } });
    await page.setViewportSize({ width: 390, height: 350 });
    await expect.poll(() => details.evaluate((node) => node.scrollHeight <= node.clientHeight))
      .toBe(true);
    await page.setViewportSize({ width: 390, height: 180 });
    await expect.poll(() => details.evaluate((node) => node.scrollHeight > node.clientHeight))
      .toBe(true);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
    await page.setViewportSize({ width: 390, height: 430 });
    await pick(page.locator("m-task-add").getByRole("button", { name: "Project" }), "No project");
    await page.getByRole("button", { name: "Clear draft", exact: true }).tap();
    expect(await title.evaluate((input) => input === document.activeElement)).toBe(true);
    await title.press("Escape");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.locator(".task-row").last().evaluate((row) =>
      row.getBoundingClientRect().bottom <= document.querySelector("m-task-add")!
        .getBoundingClientRect().top)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, "height", { configurable: true, value: 430 });
      Object.defineProperty(visualViewport!, "offsetTop", { configurable: true, value: 30 });
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect.poll(() => page.locator("m-task-add").evaluate((bar) =>
      Math.round(bar.getBoundingClientRect().bottom))).toBe(460);
    expect(await page.locator("m-task-add").evaluate((bar) =>
      parseFloat(getComputedStyle(bar).paddingBottom))).toBeLessThan(34);
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, "scale", { configurable: true, value: 2 });
      visualViewport!.dispatchEvent(new Event("scroll"));
    });
    await expect.poll(() => page.locator("m-task-add").evaluate((bar) =>
      Math.round(bar.getBoundingClientRect().bottom))).toBe(844);
    await page.evaluate(() => {
      for (const key of ["height", "offsetTop", "scale"]) {
        Reflect.deleteProperty(visualViewport!, key);
      }
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Task details", exact: true }).tap();
    expect(await page.locator("m-task-add").evaluate((bar) =>
      bar.getAnimations({ subtree: true }).length)).toBe(0);
  } finally { await context.close(); }
}, 30_000);

it("drops safe-area padding when keyboard geometry reports a resized-page keyboard", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "virtualKeyboard", {
      value: Object.assign(new EventTarget(), { boundingRect: new DOMRect() }),
    });
  });
  const page = await context.newPage();
  try {
    await page.goto(url);
    await page.locator("m-task-add button[type=submit]:not([disabled])").waitFor();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
    await page.setViewportSize({ width: 390, height: 430 });
    await page.evaluate(() => {
      const keyboard = (navigator as Navigator & {
        virtualKeyboard: EventTarget & { boundingRect: DOMRectReadOnly };
      }).virtualKeyboard;
      keyboard.boundingRect = new DOMRect(0, 430, 390, 414);
      keyboard.dispatchEvent(new Event("geometrychange"));
    });
    expect(await page.locator("m-task-add").evaluate((bar) => bar.getBoundingClientRect().bottom))
      .toBe(430);
    expect(await page.locator("m-task-add").evaluate((bar) =>
      parseFloat(getComputedStyle(bar).paddingBottom))).toBeLessThan(34);
    await page.evaluate(() => {
      const keyboard = (navigator as Navigator & {
        virtualKeyboard: EventTarget & { boundingRect: DOMRectReadOnly };
      }).virtualKeyboard;
      keyboard.boundingRect = new DOMRect();
      keyboard.dispatchEvent(new Event("geometrychange"));
    });
    expect(await page.locator("m-task-add").evaluate((bar) => getComputedStyle(bar).paddingBottom))
      .toBe("34px");
  } finally { await context.close(); }
});

it("creates, edits and reopens tasks with both statuses using durable local data", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    const title = page.getByLabel("New task title");
    await title.fill("   ");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    expect(await title.evaluate((node) => (node as HTMLInputElement).validationMessage))
      .toBe("Enter a task title.");
    await title.fill("Review launch notes");
    await page.locator("textarea[name=description]:visible").fill("Check the scope and examples.");
    expect(await page.locator("m-task-add").getByRole("button", { name: "Status" }).count())
      .toBe(0);
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    await page.getByRole("link", { name: "Review launch notes" }).click();
    expect(await page.getByRole("button", { name: "Status" }).textContent()).toContain("Todo");
    await selectStatus(page, "Done");
    const editTitle = page.getByLabel("Title (required)");
    await editTitle.fill("Review revised launch notes");
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Saved");
    await selectStatus(page, "Todo");
    await page.locator("textarea[name=description]:visible").fill("");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await page.locator(".task-link").textContent()).toContain("Review revised");
    expect(await page.locator(".task-description").count()).toBe(0);
    await page.reload();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await page.getByRole("button", { name: "Status" }).textContent()).toContain("Todo");
    await editTitle.fill("");
    await page.locator("textarea[name=description]:visible")
      .fill("Description without replacing title");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await page.locator("textarea[name=description]:visible").inputValue())
      .toBe("Description without replacing title");
    await page.getByRole("link", { name: "All tasks", exact: true }).click();
    await page.getByRole("button", { name: "Mark Review revised launch notes done" }).click();
    await page.getByRole("button", { name: /Show completed/ }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    await page.getByRole("button", { name: "Clear draft", exact: true }).click();
    await title.fill("Second task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    await page.goto(new URL("/t/10000000-0000-4000-8000-000000000001", url).href);
    await page.getByText("Sign in to open this tenant. You can still edit local work.").waitFor();
    expect(await page.locator(".task-link").count()).toBe(0);
    await page.goto(new URL("/local", url).href);
    await page.getByRole("link", { name: "Second task", exact: true }).waitFor();
    await page.getByRole("button", { name: /Show completed/ }).click();
    expect(await page.locator(".task-link").count()).toBe(2);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 30_000);

it("plays real click audio for pointer and keyboard controls and respects mute", async () => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const probe = globalThis as typeof globalThis & { soundPeaks: number[] };
    probe.soundPeaks = [];
    const original = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode) {
      const connect = original.bind(this) as (target: AudioNode) => AudioNode;
      if (destination instanceof AudioDestinationNode) {
        const analyser = this.context.createAnalyser();
        connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        setInterval(() => {
          analyser.getFloatTimeDomainData(data);
          probe.soundPeaks.push(Math.max(...data.map(Math.abs)));
        }, 5);
      }
      return connect(destination);
    } as typeof AudioNode.prototype.connect;
  });
  const page = await context.newPage();
  const peak = () => page.evaluate(() => Math.max(0,
    ...(globalThis as typeof globalThis & { soundPeaks: number[] }).soundPeaks));
  const reset = () => page.evaluate(() => {
    (globalThis as typeof globalThis & { soundPeaks: number[] }).soundPeaks = [];
  });
  try {
    await page.goto(url);
    const menu = page.getByRole("button", { name: "Open menu", exact: true });
    await menu.click();
    await expect.poll(peak).toBeGreaterThan(0.005);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await reset();
    await menu.focus();
    await page.keyboard.press("Enter");
    await expect.poll(peak).toBeGreaterThan(0.005);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Mute sounds", exact: true }).click();
    await page.waitForTimeout(400);
    await reset();
    await menu.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    // The Web Audio compressor can leave a sub-audible tail from the prior click.
    expect(await peak()).toBeLessThan(0.0001);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Unmute sounds", exact: true }).click();
    await expect.poll(peak).toBeGreaterThan(0.005);
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    await page.waitForTimeout(400);
    await reset();
    await page.getByRole("button", { name: "Clear draft", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(peak).toBeGreaterThan(0.005);
  } finally {
    await context.close();
  }
});

it("creates Todo tasks and rewards completion, but not Todo or muted changes", async () => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const probe = globalThis as typeof globalThis & { rewardNotes: number[] };
    probe.rewardNotes = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (this: OscillatorNode, ...parameters) {
      probe.rewardNotes.push(this.frequency.value);
      return start.apply(this, parameters);
    };
  });
  const page = await context.newPage();
  const notes = () => page.evaluate(() =>
    (globalThis as typeof globalThis & { rewardNotes: number[] }).rewardNotes);
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    await page.getByLabel("New task title").fill("Reward task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await notes()).toEqual([]);
    await page.getByRole("link", { name: "Reward task", exact: true }).click();
    const status = page.locator("m-task-page").getByRole("button", { name: "Status" });
    await selectStatus(page, "Done");
    await expect.poll(notes).toEqual([523.25, 654.0625, 784.875, 1046.5]);
    await page.getByRole("button", { name: "Mute sounds", exact: true }).click();
    await selectStatus(page, "Todo");
    await selectStatus(page, "Done");
    await page.waitForTimeout(300);
    expect((await notes()).length).toBe(4);
    await page.reload();
    await status.waitFor();
    expect(await notes()).toEqual([]);
    expect(await status.textContent()).toContain("Done");
  } finally { await context.close(); }
});
