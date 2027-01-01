import { afterAll, beforeAll, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import type { MInput } from "@maxhill/components/m-input";

let server: ViteDevServer;
let browser: Browser;
let url: string;

const workspace = (page: Page, name: string) => page.getByRole("navigation", { name: "Workspace" })
  .getByRole("link", { name, exact: true });
const add = (page: Page) => page.getByRole("button", { name: "+ Add", exact: true });
const inlineAdd = (page: Page) => page.getByRole("button", { name: "Add a task…", exact: true });
const details = (page: Page) => page.getByRole("link", { name: "Details", exact: true });
const fragment = (page: Page, text: string) => page.getByRole("link", { name: text });
const detailView = (page: Page) => page.locator(".workspace-detail");
const combo = (scope: Page | Locator, name: string) =>
  scope.getByRole("combobox", { name, exact: true });
const selection = (scope: Page | Locator, name: string) =>
  combo(scope, name).locator("input").inputValue();

async function selectStatus(page: Page, value: "Todo" | "Done") {
  await pick(combo(detailView(page), "Status"), value);
  await page.locator("m-input[name=title]:visible input").first().focus();
}

async function pick(field: Locator, value: string) {
  await field.locator("input").click();
  await field.getByRole("option", { name: value, exact: true }).click();
}

async function seedOrder(page: Page) {
  await page.goto(url, { timeout: 15_000 });
  await page.evaluate(async () => {
    // Resolve the app module in the browser, outside Vitest's SSR transform.
    const loadDB = new Function("return import('/src/db.ts')") as
      () => Promise<typeof import("./db")>;
    const { getDB } = await loadDB();
    const db = await getDB();
    const date = (day: number) => new Date(Date.UTC(2026, 11, day)).toISOString();
    await db.write(async (tx) => {
      await tx.table("projects").set("field", { title: "Field study", description: "",
        createdAt: date(1) });
      await tx.table("projects").set("studio", { title: "Studio", description: "",
        createdAt: date(2) });
      const tasks = [
        ["invite", "Invite participants", "todo", "field"],
        ["brief", "Write interview brief", "todo", "field"],
        ["book", "Book a room", "todo", ""],
        ["outline", "Outline the study", "done", "field"],
      ] as const;
      for (const [index, [key, title, status, projectId]] of tasks.entries()) {
        await tx.table("tasks").set(key, { title, status, projectId,
          description: "", createdAt: date(index + 1) });
      }
      const fragments = [
        ["follow-up", "Follow-up questions", "field", false],
        ["standalone", "Pick up a notebook", "", false],
        ["quote", "Quote from the pilot", "field", false],
        ["old", "Old draft questions", "field", true],
      ] as const;
      for (const [index, [key, text, projectId, archived]] of fragments.entries()) {
        await tx.table("fragments").set(key, { text, projectId, archived,
          createdAt: date(index + 1) });
      }
    });
  });
}

it("persists independent keyboard task order and mirrors pointer project moves in the rail",
  async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    try {
      await seedOrder(page);
      const todo = page.locator('[data-status="todo"] .task-title');
      const invite = page.getByRole("button", { name: "Move Invite participants" });
      const brief = "Write interview brief";
      await expect.poll(() => todo.allTextContents())
        .toEqual(["Book a room", brief, "Invite participants"]);
      expect(await invite.count()).toBe(0);
      const reorder = page.getByRole("button", { name: "Reorder", exact: true });
      await reorder.click();
      await invite.press("ArrowUp");
      await expect.poll(() => todo.allTextContents())
        .toEqual(["Book a room", "Invite participants", brief]);
      await expect.poll(() => invite.evaluate((el) => el === document.activeElement)).toBe(true);
      await workspace(page, "Projects").click();
      await page.getByText(`Next: ${brief}`).waitFor();
      await page.getByText("2 open · 2 fragments").waitFor();
      await reorder.click();
      const overview = page.locator(".project-list strong");
      const studio = page.getByRole("button", { name: "Move Studio" });
      const from = (await studio.boundingBox())!;
      const fieldRow = page.locator(".project-list li").filter({ has: page.getByRole("button", {
        name: "Move Field study", exact: true,
      }) });
      const to = (await fieldRow.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width - 20, to.y + 8, { steps: 8 });
      await expect.poll(async () => (await fieldRow.boundingBox())!.y).toBeGreaterThan(to.y + 10);
      expect(await fieldRow.evaluate((row) => getComputedStyle(row).transitionDuration))
        .toBe("0.15s");
      expect(await overview.allTextContents()).toEqual(["Field study", "Studio"]);
      await page.mouse.up();
      await expect.poll(() => overview.allTextContents()).toEqual(["Studio", "Field study"]);
      await page.reload();
      await expect.poll(() => overview.allTextContents()).toEqual(["Studio", "Field study"]);
      const rail = page.locator(".rail-project-list a");
      await expect.poll(() => rail.locator("span").allTextContents())
        .toEqual(["Studio", "Field study"]);
      await rail.getByText("Field study").click();
      await expect.poll(() => todo.allTextContents()).toEqual([brief, "Invite participants"]);
      expect(await page.getByText("Outline the study", { exact: true }).count()).toBe(0);
      await reorder.click();
      await invite.press("ArrowUp");
      await expect.poll(() => todo.allTextContents()).toEqual(["Invite participants", brief]);
      await page.getByRole("button", { name: "Done", exact: true }).click();
      expect(await invite.count()).toBe(0);
      await page.reload();
      await expect.poll(() => todo.allTextContents()).toEqual(["Invite participants", brief]);
      await page.getByRole("button", { name: /Show completed/ }).click();
      await page.locator('[data-status="done"]').getByText("Outline the study").waitFor();
      await workspace(page, "Projects").click();
      await page.getByText("Next: Invite participants").waitFor();
      await workspace(page, "All tasks").click();
      await expect.poll(() => todo.allTextContents())
        .toEqual(["Book a room", "Invite participants", brief]);
    } finally { await context.close(); }
  }, 30_000);

it("persists filtered touch moves and preserves archived fragments and search", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await seedOrder(page);
    await workspace(page, "Fragments").tap();
    const rows = page.locator(".fragment-preview");
    const followUp = "Follow-up questions";
    const quote = "Quote from the pilot";
    const grip = page.getByRole("button", { name: `Move ${followUp}` });
    await page.getByRole("button", { name: /Show archived/ }).tap();
    await page.getByText("Old draft questions").waitFor();
    await page.getByRole("button", { name: "Reorder" }).tap();
    await grip.tap();
    await page.getByRole("button", { name: "Move up" }).tap();
    await expect.poll(() => rows.allTextContents())
      .toEqual([quote, followUp, "Pick up a notebook", "Old draft questions"]);
    await page.getByRole("button", { name: /Hide archived/ }).tap();
    await page.getByText("Filter by project", { exact: true }).tap();
    const filter = combo(page, "Fragment project filter");
    await filter.locator("input").tap();
    await filter.getByRole("option", { name: "Field study" }).tap();
    await expect.poll(() => rows.allTextContents()).toEqual([quote, followUp]);
    const touch = await context.newCDPSession(page);
    const quoteRow = page.locator(".fragment-row").filter({ has: fragment(page, quote) });
    for (const finish of ["touchCancel", "touchEnd"] as const) {
      const from = (await grip.boundingBox())!;
      const to = (await quoteRow.boundingBox())!;
      const point = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove",
        touchPoints: [{ ...point, y: to.y + 6 }] });
      await expect.poll(async () => (await quoteRow.boundingBox())!.y).toBeGreaterThan(to.y + 10);
      expect(await quoteRow.evaluate((row) => getComputedStyle(row).transitionDuration)).toBe("0s");
      await touch.send("Input.dispatchTouchEvent", { type: finish, touchPoints: [] });
      await expect.poll(() => quoteRow.evaluate((row) => getComputedStyle(row).transform))
        .toBe("none");
      await expect.poll(() => rows.allTextContents())
        .toEqual(finish === "touchCancel" ? [quote, followUp] : [followUp, quote]);
    }
    await touch.detach();
    expect(await page.getByRole("button", { name: "Move down" }).count()).toBe(0);
    await page.reload();
    await expect.poll(() => rows.allTextContents())
      .toEqual([followUp, quote, "Pick up a notebook"]);
    await page.getByRole("link", { name: "Search workspace" }).click();
    await page.getByRole("searchbox").fill("pilot");
    await fragment(page, quote).waitFor();
    expect(await page.getByRole("button", { name: /^Move/ }).count()).toBe(0);
    await page.goto(new URL("/projects/field/fragments", url).href);
    await expect.poll(() => rows.allTextContents()).toEqual([quote, followUp]);
  } finally { await context.close(); }
}, 30_000);

it("holds checked tasks until two seconds after the latest completion", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.clock.install({ time: new Date("2027-01-01T08:00:00Z") });
    await seedOrder(page);
    await page.clock.pauseAt(new Date("2027-01-01T10:00:00Z"));
    const active = page.locator('.task-group[aria-labelledby="group-todo"]');
    const mark = (title: string, state: string) => page.getByRole("button", {
      name: `Mark ${title} ${state}`, exact: true,
    });
    await mark("Book a room", "done").click();
    await mark("Book a room", "todo").waitFor();
    expect(await active.locator('[data-key="book"] .task-title').evaluate((node) =>
      getComputedStyle(node).textDecorationLine)).toBe("line-through");
    expect(await page.evaluate(async () => {
      const { getDB } = await (new Function("return import('/src/db.ts')")() as
        Promise<typeof import("./db")>);
      return (await (await getDB()).table("tasks").get("book"))?.status;
    })).toBe("done");
    await page.clock.runFor(1100);
    await mark("Write interview brief", "done").click();
    await mark("Write interview brief", "todo").waitFor();
    await page.clock.runFor(1100);
    // The first deadline has passed, but the second check restarted it for both.
    expect(await active.locator('[data-status="done"]').count()).toBe(2);
    await page.clock.runFor(899);
    expect(await active.locator('[data-status="done"]').count()).toBe(2);
    await page.clock.runFor(1);
    await expect.poll(() => active.locator('[data-status="done"]').count()).toBe(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await mark("Write interview brief", "done").waitFor();
    await mark("Invite participants", "done").click();
    await mark("Invite participants", "todo").waitFor();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await mark("Invite participants", "done").waitFor();
    await page.clock.runFor(2200);
    expect(await mark("Invite participants", "done").count()).toBe(1);
    await page.clock.resume();
    await page.reload();
    await mark("Invite participants", "done").waitFor();
    expect(await active.locator('[data-status="done"]').count()).toBe(0);
  } finally { await page.close(); }
}, 20_000);

it("keeps keyboard focus in the list and undoes only the changed field", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await seedOrder(page);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const mark = (name: string) => page.getByRole("button", { name: `Mark ${name} done` });
    await mark("Write interview brief").press("Enter");
    await expect.poll(() => mark("Invite participants").evaluate((el) => el.matches(":focus")))
      .toBe(true);
    await page.evaluate(async () => {
      const loadDB = new Function("return import('/src/db.ts')") as
        () => Promise<typeof import("./db")>;
      const db = await (await loadDB()).getDB();
      await db.table("tasks").set("brief", { title: "Revised brief" });
    });
    await undo.click();
    await mark("Revised brief").waitFor();
    await mark("Invite participants").press("Enter");
    await expect.poll(() => mark("Revised brief").evaluate((el) => el.matches(":focus")))
      .toBe(true);
    await mark("Book a room").press("Enter");
    await expect.poll(() => mark("Revised brief").evaluate((el) => el.matches(":focus")))
      .toBe(true);
    await mark("Revised brief").press("Enter");
    await page.locator(".completed-tasks > button:focus").waitFor();
    await workspace(page, "Fragments").click();
    await fragment(page, "Quote from the pilot").click();
    const archive = page.getByRole("button", { name: "Archive", exact: true });
    await archive.click();
    await page.getByRole("button", { name: "Restore", exact: true }).waitFor();
    await undo.click();
    await archive.waitFor();
  } finally { await page.close(); }
}, 30_000);

it("shows all tasks and scopes projects without losing assignments or metadata", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await add(page).click();
    await page.getByLabel("New task title").fill("Global note");
    await page.getByRole("button", { name: "Add task" }).click();
    await workspace(page, "Projects").click();
    await page.getByLabel("Project title (required)").fill("Website launch");
    await page.getByRole("form", { name: "New project" })
      .getByText("Add description", { exact: true }).click();
    await page.getByLabel("Project description (optional)").fill("Prepare the next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Website launch", exact: true }).waitFor();
    const projectPath = new URL(page.url()).pathname;
    expect(await page.locator("#app h1").count()).toBe(1);
    await details(page).click();
    await page.getByLabel("Project title (required)").fill("Website relaunch");
    await page.getByLabel("Project description (optional)").fill("Updated scope");
    await page.getByRole("heading", { name: "Website relaunch", exact: true }).waitFor();
    await expect.poll(() => page.getByLabel("New task title").isVisible()).toBe(false);
    await page.getByRole("link", { name: "Tasks", exact: true }).click();
    expect(await page.getByLabel("Project title (required)").isVisible()).toBe(false);
    await add(page).click();
    await page.getByLabel("New task title").fill("Publish site");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Publish site", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Global note", exact: true }).count()).toBe(0);
    await workspace(page, "All tasks").click();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    await page.locator(".task-row").filter({ hasText: "Publish site" })
      .getByRole("link", { name: "Website relaunch" }).click();
    await page.getByRole("heading", { name: "Website relaunch" }).waitFor();
    await page.getByRole("link", { name: "/projects", exact: true }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await expect.poll(() => page.getByLabel("New task title").isVisible()).toBe(false);
    await workspace(page, "All tasks").click();
    await page.getByRole("heading", { name: "All tasks", exact: true }).waitFor();
    expect(await add(page).isVisible()).toBe(true);
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await pick(combo(detailView(page), "Project"), "Website relaunch");
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Project: Website relaunch. Saved on this device.");
    await page.goto(new URL(projectPath, url).href);
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    await details(page).click();
    expect(await page.getByLabel("Project description (optional)").inputValue())
      .toBe("Updated scope");
    await page.getByRole("link", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await pick(combo(detailView(page), "Project"), "No project");
    await workspace(page, "All tasks").click();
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
    await workspace(page, "Projects").click();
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
    await workspace(page, "Fragments").click();
    await add(page).click();
    await page.getByLabel("Fragment text").fill("Global feedback about colors");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Global feedback about colors").waitFor();
    await workspace(page, "Projects").click();
    await page.getByLabel("Project title (required)").fill("Launch plan");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Launch plan", exact: true }).waitFor();
    const project = page.getByRole("navigation", { name: "Project views" });
    await project.getByRole("link", { name: "Fragments" }).click();
    await add(page).click();
    await page.getByLabel("Fragment text").fill("Add keyboard shortcuts");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await page.getByText("Add keyboard shortcuts").waitFor();
    expect(await page.getByText("Global feedback about colors").count()).toBe(0);
    await workspace(page, "Fragments").click();
    await page.getByText("Global feedback about colors").waitFor();
    await page.getByText("Filter by project").click();
    await pick(combo(page, "Fragment project filter"), "No project");
    expect(await page.getByText("Add keyboard shortcuts").count()).toBe(0);
    await pick(combo(page, "Fragment project filter"), "All projects");
    await page.getByRole("link", { name: "Search workspace" }).click();
    const query = page.getByRole("searchbox");
    await query.fill("keyboard");
    await fragment(page, "Add keyboard shortcuts").click();
    const row = detailView(page);
    await row.getByRole("button", { name: "Edit", exact: true }).click();
    expect(await selection(row, "Fragment project")).toBe("Launch plan");
    await row.getByLabel("Fragment text").fill("Add accessible keyboard shortcuts");
    await expect.poll(() => row.locator("[data-edit-status]").textContent()).toContain("Saved");
    await row.getByRole("button", { name: "Done editing" }).click();
    await row.getByRole("button", { name: "Archive", exact: true }).click();
    await row.getByRole("navigation", { name: "Detail navigation" })
      .getByRole("link", { name: "Close details" }).click();
    expect(await query.inputValue()).toBe("keyboard");
    await page.getByText("No matches. Try another word.").waitFor();
    await page.getByLabel("Include completed and archived").check();
    await fragment(page, "Add accessible keyboard shortcuts").waitFor();
    await workspace(page, "Fragments").click();
    await page.reload();
    const history = page.getByRole("button", { name: /Show archived/ });
    await history.waitFor();
    expect(await fragment(page, "Add accessible keyboard shortcuts").count()).toBe(0);
    await history.click();
    await fragment(page, "Add accessible keyboard shortcuts").click();
    await row.getByRole("button", { name: "Restore", exact: true }).click();
    await workspace(page, "Launch plan").click();
    await project.getByRole("link", { name: "Fragments" }).click();
    await fragment(page, "Add accessible keyboard shortcuts").waitFor();
  } finally { await context.close(); }
}, 30_000);

it("retains invalid and failed fragment edits until they can be saved", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/fragments", url).href);
    await add(page).click();
    await page.getByLabel("Fragment text").fill("Original fragment");
    await page.getByRole("button", { name: "Add fragment" }).click();
    await fragment(page, "Original fragment").click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const text = detailView(page).getByLabel("Fragment text");
    const status = page.locator("[data-edit-status]");
    await text.fill("   ");
    await text.blur();
    await expect.poll(() => status.textContent()).toContain("previous text is retained");
    await page.reload();
    await expect.poll(() => text.inputValue()).toBe("   ");
    await text.fill("Changed fragment");
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.reload();
    await detailView(page).getByText("Changed fragment").waitFor();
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
    await workspace(page, "All tasks").click();
    await workspace(page, "Fragments").click();
    await fragment(page, "Changed fragment").click();
    expect(await text.inputValue()).toBe("Draft after failure");
    await page.reload();
    await expect.poll(() => text.inputValue()).toBe("Draft after failure");
    await page.evaluate(() => sessionStorage.removeItem("fail-fragment"));
    await page.getByRole("button", { name: "Retry saving" }).click();
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.getByRole("button", { name: "Done editing" }).click();
    await page.reload();
    await detailView(page).getByText("Draft after failure").waitFor();
  } finally { await context.close(); }
}, 30_000);

it("distinguishes empty and search results and supports keyboard and touch pickers", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/fragments", url).href);
    await page.getByText("No active fragments.").waitFor();
    await page.getByRole("button", { name: "What’s a fragment?" }).tap();
    const help = page.getByRole("dialog", { name: "What’s a fragment?" });
    await help.getByText("Possible task").waitFor();
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "What have you noticed?", exact: true }).tap();
    await page.getByLabel("Fragment text").fill("Visible idea");
    await page.getByRole("button", { name: "Add fragment" }).tap();
    await page.getByText("Visible idea").waitFor();
    await page.getByRole("link", { name: "Search workspace" }).tap();
    const query = page.getByRole("searchbox");
    await query.fill("not present");
    await page.getByText("No matches. Try another word.").waitFor();
    await query.fill("visible");
    await fragment(page, "Visible idea").tap();
    await detailView(page).getByText("Visible idea").waitFor();
    expect(await query.isVisible()).toBe(false);
    await detailView(page).getByRole("button", { name: "Edit", exact: true }).tap();
    const project = combo(detailView(page), "Fragment project");
    await project.locator("input").focus();
    await page.keyboard.press("ArrowDown");
    await project.getByRole("option", { name: "No project" }).waitFor();
    expect(await project.getAttribute("aria-activedescendant")).toBeTruthy();
    await page.keyboard.press("Escape");
    await detailView(page).getByRole("navigation", { name: "Detail navigation" })
      .getByRole("link", { name: "Search" }).tap();
    expect(await query.inputValue()).toBe("visible");
  } finally { await context.close(); }
}, 30_000);

it.each([false, true])("confirms deletion and returns to its view (%s)", async (assigned) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(url);
    if (assigned) {
      await workspace(page, "Projects").click();
      await page.getByLabel("Project title (required)").fill("Keep this project");
      await page.getByRole("button", { name: "Create project", exact: true }).click();
      await page.getByRole("heading", { name: "Keep this project", exact: true }).waitFor();
    }
    const returnPath = new URL(page.url()).pathname;
    await add(page).click();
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

it("keeps a single selection when switching between phone and desktop", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true, reducedMotion: "no-preference" });
  const page = await context.newPage();
  try {
    await page.goto(url);
    await inlineAdd(page).tap();
    const nav = page.getByRole("navigation", { name: "Workspace" });
    expect(await nav.getByRole("button", { name: "+ Add", exact: true }).count()).toBe(0);
    await page.getByLabel("New task title").fill("Selected task");
    await page.getByRole("button", { name: "Add task", exact: true }).tap();
    const item = page.getByRole("link", { name: "Selected task", exact: true });
    await item.tap();
    await detailView(page).getByRole("heading", { name: "Selected task" }).waitFor();
    const submenu = detailView(page).getByRole("navigation", { name: "Detail navigation" });
    const mobileBack = submenu.getByRole("link", { name: "All tasks" });
    expect(await mobileBack.getAttribute("href")).toBe("/");
    expect(await item.isVisible()).toBe(false);
    const selectedUrl = page.url();
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(await item.getAttribute("aria-current")).toBe("true");
    expect(page.url()).toBe(selectedUrl);
    await submenu.getByRole("link", { name: "Close details" }).press("Enter");
    await item.waitFor();
    expect(await detailView(page).count()).toBe(0);
  } finally { await context.close(); }
});

it("returns from a project, its task and fragment pages, and a standalone fragment", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await seedOrder(page);
    await workspace(page, "Projects").tap();
    const project = page.getByRole("link", { name: /Field study/ });
    const pageNav = page.getByRole("navigation", { name: "Page navigation", exact: true });
    const detailNav = page.getByRole("navigation", { name: "Detail navigation", exact: true });
    expect(await pageNav.count()).toBe(0);
    await project.tap();
    await pageNav.getByRole("link", { name: "Projects" }).tap();
    await page.waitForURL("**/projects");

    await project.tap();
    await page.getByRole("link", { name: "Invite participants", exact: true }).tap();
    await detailNav.getByRole("link", { name: "Field study" }).tap();
    await page.waitForURL("**/projects/field");
    await page.getByRole("navigation", { name: "Project views" })
      .getByRole("link", { name: "Fragments" }).tap();
    await fragment(page, "Follow-up questions").tap();
    await detailNav.getByRole("link", { name: "Field study" }).tap();
    await page.waitForURL("**/projects/field/fragments");

    await workspace(page, "Fragments").tap();
    await fragment(page, "Pick up a notebook").tap();
    await detailNav.getByRole("link", { name: "Fragments" }).tap();
    await page.waitForURL(new URL("/fragments", url).href);
    await fragment(page, "Pick up a notebook").waitFor();
  } finally { await context.close(); }
}, 30_000);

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
    expect(await page.locator('m-input[name="title"]').evaluate((input) =>
      (input as MInput).validationMessage))
      .toBe("Enter a project title.");
    await title.fill("Launch");
    await title.press("Enter");
    await page.getByRole("heading", { name: "Launch", exact: true }).waitFor();
    expect(await page.locator("#app h1").count()).toBe(1);
    expect(await title.isVisible()).toBe(false);
    await details(page).click();
    await title.fill("Launch revised");
    await title.press("Enter");
    await page.getByRole("heading", { name: "Launch revised", exact: true }).waitFor();
    expect(await page.title()).toBe("Launch revised · Projects");
    await title.fill("");
    await page.getByLabel("Project description (optional)").focus();
    await expect.poll(() => page.locator("m-projects-page").getByRole("status").textContent())
      .toContain("previous title is retained");
    await page.reload();
    expect(await title.inputValue()).toBe("Launch revised");
    await workspace(page, "All tasks").click();
    await expect.poll(() => page.locator("#app h1").evaluate((h1) =>
      h1 === document.activeElement && h1.textContent === "All tasks")).toBe(true);
    await page.goBack();
    await expect.poll(() => page.locator("#app h1").evaluate((h1) =>
      h1 === document.activeElement && h1.textContent === "Launch revised")).toBe(true);
    await workspace(page, "Projects").click();
    const newProject = page.getByRole("button", { name: "New project", exact: true });
    expect(await newProject.getAttribute("aria-expanded")).toBe("false");
    await newProject.click();
    expect(await title.evaluate((input) => input.matches(":focus"))).toBe(true);
    await title.fill("Project draft");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    expect(await newProject.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await title.isVisible()).toBe(false);
    await newProject.click();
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
    await add(page).click();
    await page.getByLabel("New task title").fill("Safe task");
    await fail();
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByText(/Could not add task/).waitFor();
    expect(await page.getByLabel("New task title").inputValue()).toBe("Safe task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByRole("link", { name: "Safe task", exact: true }).click();
    const status = page.locator("m-task-page .save-status");
    const project = combo(detailView(page), "Project");
    await fail();
    await selectStatus(page, "Done");
    await expect.poll(() => status.textContent()).toContain("Could not change status");
    expect(await selection(detailView(page), "Status")).toBe("Todo");
    await fail();
    await pick(project, "No project");
    await expect.poll(() => status.textContent()).toContain("Could not move task");
    expect(await selection(detailView(page), "Project")).toBe("Safe project");
    const title = page.getByLabel("Title (required)");
    await fail();
    await title.fill("Unsaved draft");
    await expect.poll(() => status.textContent()).toContain("Your edit is still in the form");
    expect(await title.inputValue()).toBe("Unsaved draft");
    await title.fill("Retried draft");
    await expect.poll(() => status.textContent()).toContain("Saved on this device");
    await page.reload();
    expect(await title.inputValue()).toBe("Retried draft");
    expect(await selection(detailView(page), "Project")).toBe("Safe project");
    expect(await selection(detailView(page), "Status")).toBe("Todo");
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
    await add(page).click();
    await page.locator(".capture-form button[type=submit]:not([disabled])")
      .waitFor({ state: "attached" });
    expect(await reload.count()).toBe(0);
  } finally { await context.close(); }
});

it("preserves separate quick-add drafts and allows a standalone destination", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await add(page).click();
    const title = page.getByLabel("New task title");
    const capture = page.getByRole("form", { name: "Quick add" });
    await title.fill("Quick global");
    await title.press("Enter");
    await page.getByRole("link", { name: "Quick global", exact: true }).waitFor();
    await expect.poll(() => title.inputValue()).toBe("");
    expect(await capture.getByText("This field is required", { exact: true }).isVisible())
      .toBe(false);
    await page.keyboard.type("Quick follow-up");
    await page.keyboard.press("Enter");
    await page.getByRole("link", { name: "Quick follow-up", exact: true }).waitFor();
    await expect.poll(() => title.inputValue()).toBe("");
    expect(await title.evaluate((input) => input.matches(":focus"))).toBe(true);
    await title.press("Escape");
    await capture.waitFor({ state: "hidden" });
    expect(await inlineAdd(page).evaluate((button) => button === document.activeElement))
      .toBe(true);
    await workspace(page, "Projects").click();
    await page.getByLabel("Project title (required)").fill("Next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Next release", exact: true }).waitFor();
    await add(page).click();
    expect(await title.inputValue()).toBe("");
    const project = combo(capture, "Project");
    const selectedProject = () => selection(capture, "Project");
    expect(await selectedProject()).toBe("Next release");
    await project.locator("input").click();
    await page.keyboard.press("Escape");
    expect(await title.isVisible()).toBe(true);
    await pick(project, "No project");
    await title.fill("Global from project");
    await capture.locator("summary").click();
    const description = capture.getByLabel("Description (optional)");
    expect(await description.getAttribute("rows")).toBe("2");
    await description.fill("First line\nSecond line");
    await pick(combo(capture, "Type"), "Fragment");
    await capture.getByLabel("Fragment text").fill("Fragment draft");
    await pick(combo(capture, "Type"), "Task");
    await title.press("Escape");
    await capture.waitFor({ state: "hidden" });
    await workspace(page, "All tasks").click();
    await add(page).click();
    expect(await title.inputValue()).toBe("");
    await title.fill("Another task");
    await title.press("Enter");
    await page.getByRole("link", { name: "Another task" }).waitFor();
    await page.locator(".rail-project-list a").click();
    await page.getByRole("button", { name: /Resume task/ }).click();
    expect(await title.inputValue()).toBe("Global from project");
    expect(await description.inputValue()).toBe("First line\nSecond line");
    expect(await selectedProject()).toBe("No project");
    await description.press("Control+Enter");
    await expect.poll(() => description.inputValue()).toBe("");
    await title.press("Escape");
    await page.getByRole("button", { name: "Resume fragment" }).click();
    expect(await capture.getByLabel("Fragment text").inputValue()).toBe("Fragment draft");
    expect(await selectedProject()).toBe("Next release");
    await page.getByRole("link", { name: "View", exact: true }).click();
    await page.getByRole("link", { name: "Global from project" }).waitFor();
    await page.getByRole("link", { name: "Global from project" }).click();
    expect(await page.locator("m-task-page textarea").inputValue()).toBe("First line\nSecond line");
  } finally { await context.close(); }
}, 30_000);

it("fits Quick add above the keyboard and stacks the pickers when needed", async () => {
  const context = await browser.newContext({ viewport: { width: 430, height: 932 },
    isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(new URL("/search", url).href);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 59, left: 12, right: 8, bottom: 34 },
    });
    const nav = page.getByRole("navigation", { name: "Workspace" });
    expect(await nav.evaluate((bar) => getComputedStyle(bar).paddingBottom)).toBe("34px");
    await page.keyboard.press("Control+k");
    await page.getByRole("option", { name: /New task/ }).tap();
    const capture = page.getByRole("dialog", { name: "Quick add" });
    const type = combo(capture, "Type");
    const project = combo(capture, "Project");
    const onSameRow = async () => {
      const first = (await type.locator("input").boundingBox())!;
      const second = (await project.locator("input").boundingBox())!;
      return Math.abs(first.y - second.y) < 1 && first.x + first.width <= second.x &&
        Math.min(first.height, second.height) >= 44;
    };
    await page.evaluate(async () => {
      await document.fonts.ready;
      Object.defineProperty(visualViewport!, "height", { configurable: true, value: 458 });
      Object.defineProperty(visualViewport!, "offsetTop", { configurable: true, value: 32 });
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    const fits = () => capture.evaluate((dialog) => {
      const { top, bottom } = dialog.getBoundingClientRect();
      const button = dialog.querySelector("button[type=submit]")!.getBoundingClientRect();
      return dialog.scrollHeight <= dialog.clientHeight + 1 && dialog.scrollTop === 0 &&
        button.top >= top && button.bottom <= bottom &&
        bottom <= visualViewport!.offsetTop + visualViewport!.height &&
        document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)
          === dialog.querySelector("button[type=submit]");
    });
    await expect.poll(fits).toBe(true);
    await expect.poll(onSameRow).toBe(true);
    const overlay = (await capture.boundingBox())!;
    expect(overlay.y).toBeGreaterThanOrEqual(59);
    expect(overlay.y).toBeLessThanOrEqual(69);
    expect(overlay.x).toBeGreaterThan(12);
    expect(overlay.x + overlay.width).toBeLessThan(422);
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, "height");
      Reflect.deleteProperty(visualViewport!, "offsetTop");
      visualViewport!.dispatchEvent(new Event("scroll"));
    });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
    await page.setViewportSize({ width: 320, height: 430 });
    const stacked = async () => (await project.boundingBox())!.y > (await type.boundingBox())!.y;
    await expect.poll(stacked).toBe(true);
    await page.setViewportSize({ width: 390, height: 430 });
    await expect.poll(onSameRow).toBe(true);
    const largeText = await page.addStyleTag({ content: "html { font-size: 150%; }" });
    await expect.poll(stacked).toBe(true);
    await largeText.evaluate((style) => style.parentNode?.removeChild(style));
    await expect.poll(fits).toBe(true);
    await page.setViewportSize({ width: 390, height: 250 });
    await expect.poll(() => capture.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await capture.getByLabel("New task title").fill("Still reachable when stacked or scrolling");
    await capture.getByRole("button", { name: "Add task", exact: true }).tap();
    await capture.getByRole("button", { name: "Close ×", exact: true }).tap();
    await page.getByRole("link", { name: "View", exact: true }).tap();
    await page.getByRole("link", { name: "Still reachable when stacked or scrolling" }).waitFor();
  } finally { await context.close(); }
}, 30_000);

it("keeps capture controls clear of labels and entry fields", async () => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await inlineAdd(page).tap();
    const capture = page.getByRole("form", { name: "Quick add" });
    for (const kind of ["Task", "Fragment"]) {
      await pick(combo(capture, "Type"), kind);
      for (const width of [320, 390, 1000]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => capture.evaluate((form) => {
          const field = form.querySelector("[data-entry]")!;
          const label = field.shadowRoot!.querySelector("label")!;
          const input = field.shadowRoot!.querySelector("input,textarea")!
            .getBoundingClientRect();
          const text = new Range();
          text.selectNodeContents(label);
          const caption = text.getBoundingClientRect();
          const controls = [...form.querySelectorAll<HTMLButtonElement>(".capture-entry > button")]
            .map((button) => button.getBoundingClientRect());
          return controls.every((button) => button.bottom <= input.top &&
            button.left >= caption.right && button.width >= 44 && button.height >= 44);
        })).toBe(true);
      }
    }
    await capture.getByRole("button", { name: "What’s a fragment?" }).tap();
    await page.getByRole("dialog", { name: "What’s a fragment?" }).waitFor();
    await page.getByRole("button", { name: "Close explanation" }).tap();
    await capture.getByRole("button", { name: "Minimise capture" }).tap();
    await page.getByRole("button", { name: "What have you noticed?", exact: true }).tap();
    await capture.getByLabel("Fragment text").waitFor();
  } finally { await context.close(); }
});

it("creates a task and a fragment through the pickers in a keyboard-sized viewport", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 430 },
    isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await seedOrder(page);
    await inlineAdd(page).tap();
    const capture = page.getByRole("form", { name: "Quick add" });
    const type = combo(capture, "Type");
    const project = combo(capture, "Project");
    await project.locator("input").tap();
    await project.getByRole("option", { name: "Studio", exact: true }).tap();
    await capture.getByLabel("New task title").fill("Keep this reachable");
    await capture.getByRole("button", { name: "Add task", exact: true }).tap();
    const task = page.getByRole("link", { name: "Keep this reachable", exact: true });
    await page.locator(".task-row").filter({ has: task }).getByText("Studio", { exact: true })
      .waitFor();
    await expect.poll(() => capture.getByLabel("New task title").inputValue()).toBe("");
    expect(await selection(capture, "Project")).toBe("Studio");
    await type.locator("input").tap();
    await type.getByRole("option", { name: "Fragment", exact: true }).tap();
    await project.locator("input").tap();
    await project.getByRole("option", { name: "Field study", exact: true }).tap();
    const text = capture.getByLabel("Fragment text");
    await text.fill("Short viewport fragment");
    await text.press("Enter");
    await text.pressSequentially('"yes" &amp;');
    await capture.getByRole("button", { name: "Minimise capture" }).tap();
    await page.getByRole("button", { name: /Resume fragment/ }).tap();
    expect(await text.inputValue()).toBe('Short viewport fragment\n"yes" &amp;');
    await capture.getByRole("button", { name: "Add fragment", exact: true }).tap();
    await expect.poll(() => text.inputValue()).toBe("");
    expect(await text.evaluate((input) => input.matches(":focus"))).toBe(true);
    expect(await capture.getByText("This field is required", { exact: true }).isVisible())
      .toBe(false);
    expect(await selection(capture, "Type")).toBe("Fragment");
    expect(await selection(capture, "Project")).toBe("Field study");
    await page.keyboard.type("Second fragment");
    await page.keyboard.press("Control+Enter");
    await expect.poll(() => text.inputValue()).toBe("");
    await page.getByRole("link", { name: "View", exact: true }).tap();
    await page.waitForURL("**/projects/field/fragments");
    await fragment(page, "Short viewport fragment").waitFor();
    await fragment(page, "Second fragment").waitFor();
  } finally { await context.close(); }
}, 30_000);

it("creates, edits and reopens tasks with both statuses using durable local data", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await add(page).click();
    const title = page.getByLabel("New task title");
    await title.fill("   ");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    expect(await page.locator('m-input[data-entry]').evaluate((node) =>
      (node as MInput).validationMessage))
      .toBe("Enter a task title.");
    await title.fill("Review launch notes");
    await page.locator(".capture-form summary").click();
    await page.locator("m-textarea[name=description]:visible textarea")
      .fill("Check the scope and examples.");
    expect(await combo(page.locator(".capture-form"), "Status").count())
      .toBe(0);
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    await page.getByRole("link", { name: "Review launch notes" }).click();
    expect(await selection(detailView(page), "Status")).toBe("Todo");
    await selectStatus(page, "Done");
    const editTitle = page.getByLabel("Title (required)");
    await editTitle.fill("Review revised launch notes");
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Saved");
    await selectStatus(page, "Todo");
    await page.locator("m-textarea[name=description]:visible textarea").fill("");
    await workspace(page, "All tasks").click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await page.locator(".task-link").textContent()).toContain("Review revised");
    await expect.poll(() => page.locator(".task-description").count()).toBe(0);
    await page.reload();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await selection(detailView(page), "Status")).toBe("Todo");
    await editTitle.fill("");
    await page.locator("m-textarea[name=description]:visible textarea")
      .fill("Description without replacing title");
    await workspace(page, "All tasks").click();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await page.locator("m-textarea[name=description]:visible textarea").inputValue())
      .toBe("Description without replacing title");
    await workspace(page, "All tasks").click();
    await page.getByRole("button", { name: "Mark Review revised launch notes done" }).click();
    await page.getByRole("button", { name: /Show completed/ }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await add(page).click();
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
    await add(page).click();
    await page.waitForTimeout(400);
    await reset();
    await page.getByRole("button", { name: "Minimise capture", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(peak).toBeGreaterThan(0.005);
  } finally {
    await context.close();
  }
});

it.each([1280, 390])("links fragments and tasks independently at width %s", async (width) => {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await seedOrder(page);
    await page.goto(new URL("/tasks/invite", url).href);
    const links = page.locator(".workspace-detail m-item-links");
    await links.getByText("No linked fragments.").waitFor();
    await links.getByRole("button", { name: "Link fragment…", exact: true }).click();
    expect(await links.locator(".link-choices .linked-preview").allTextContents())
      .toEqual(["Follow-up questions", "Quote from the pilot", "Pick up a notebook"]);
    await links.getByRole("checkbox", { name: /Follow-up questions/ }).check();
    await links.getByRole("checkbox", { name: /Quote from the pilot/ }).check();
    await links.getByRole("checkbox", { name: "Include archived" }).check();
    await links.getByRole("checkbox", { name: /Old draft questions/ }).check();
    await links.getByLabel("Search fragments").fill("notebook");
    await links.getByRole("checkbox", { name: /Pick up a notebook/ }).check();
    await links.getByLabel("Search fragments").fill("no match here");
    await links.getByText("No matching fragments.").waitFor();
    await page.reload();
    await expect.poll(() => links.locator(".linked-items li").count()).toBe(4);
    await links.getByRole("link", { name: "Follow-up questions", exact: true }).click();
    await links.getByRole("link", { name: /Invite participants/ }).waitFor();
    await detailView(page).locator('nav a[href="/tasks/invite"]').click();
    await detailView(page).getByRole("heading", { name: "Invite participants" }).waitFor();
    await links.getByRole("link", { name: "Follow-up questions", exact: true }).click();
    await links.getByRole("button", { name: "Link task…", exact: true }).click();
    await links.getByRole("checkbox", { name: /Book a room/ }).check();
    await links.getByRole("checkbox", { name: "Include completed" }).check();
    await links.getByRole("checkbox", { name: /Outline the study/ }).check();
    await links.getByRole("button", { name: "Close picker" }).click();
    await detailView(page).getByRole("button", { name: "Edit", exact: true }).click();
    await pick(combo(detailView(page), "Fragment project"), "Studio");
    await expect.poll(() => detailView(page).locator("[data-edit-status]").textContent())
      .toContain("Saved on this device");
    await detailView(page).getByRole("button", { name: "Done editing" }).click();
    await detailView(page).getByRole("button", { name: "Archive", exact: true }).click();
    await links.getByRole("link", { name: /Invite participants/ }).click();
    await links.getByRole("link", { name: /Follow-up questions.*Archived/ }).waitFor();
    await selectStatus(page, "Done");
    await pick(combo(detailView(page), "Project"), "Studio");
    await expect.poll(() => links.locator(".linked-items li").count()).toBe(4);
    await links.getByRole("link", { name: /Follow-up questions.*Archived/ }).click();
    await links.getByRole("link", { name: /Invite participants.*Done.*Studio/ }).waitFor();
    await links.getByRole("button", { name: "Unlink Invite participants" }).click();
    await links.getByText(/Unlinked on this device/).waitFor();
    await expect.poll(() => links.locator(".linked-items li").count()).toBe(2);
    await page.reload();
    await expect.poll(() => links.locator(".linked-items li").count()).toBe(2);
    await links.getByRole("link", { name: /Book a room/ }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await detailView(page).getByRole("button", { name: "Delete task", exact: true }).click();
    await page.waitForURL(new URL("/fragments/follow-up", url).href);
    await page.reload();
    await expect.poll(() => links.locator(".linked-items li").count()).toBe(1);
    await detailView(page).getByText("Follow-up questions", { exact: true }).waitFor();
    await links.getByRole("link", { name: /Outline the study.*Done/ }).waitFor();
  } finally { await context.close(); }
}, 30_000);

it.each(["tasks/invite", "fragments/follow-up"])(
  "keeps focused linking forms clear of mobile navigation on %s", async (path) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    try {
      await seedOrder(page);
      await page.goto(new URL(`/${path}`, url).href);
      const links = detailView(page).locator("m-item-links");
      const task = path.startsWith("tasks");
      await links.getByRole("button", { name: task ? "Link fragment…" : "Link task…",
        exact: true }).tap();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport!, "height", { configurable: true, value: 360 });
        Object.defineProperty(visualViewport!, "offsetTop", { configurable: true, value: 24 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      const nav = page.getByRole("navigation", { name: "Workspace", includeHidden: true });
      await expect.poll(() => nav.isVisible()).toBe(false);
      const search = links.getByLabel(task ? "Search fragments" : "Search tasks");
      await search.fill(task ? "notebook" : "room");
      const choice = links.getByRole("checkbox", {
        name: task ? /Pick up a notebook/ : /Book a room/,
      });
      await choice.evaluate((input) => input.scrollIntoView({ block: "center" }));
      const reachable = (control: Locator) => control.evaluate((input) => {
        const rect = input.getBoundingClientRect();
        const viewport = visualViewport!;
        const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return rect.top >= viewport.offsetTop &&
          rect.bottom <= viewport.offsetTop + viewport.height &&
          (target === input || input.contains(target));
      });
      await expect.poll(() => reachable(choice)).toBe(true);
      await choice.check();
      await links.getByText(/Linked on this device/).waitFor();
      await links.getByRole("button", { name: "Close picker" }).tap();
      await expect.poll(() => nav.isVisible()).toBe(true);
      if (!task) {
        await links.getByRole("button", { name: "Create task…", exact: true }).tap();
        await links.getByLabel("Linked task title").fill("Review the pilot");
        await expect.poll(() => nav.isVisible()).toBe(false);
        const project = combo(links, "Linked task project");
        await project.evaluate((input) => input.scrollIntoView({ block: "start" }));
        await pick(project, "Studio");
        const create = links.getByRole("button", { name: "Create linked task", exact: true });
        await create.evaluate((button) => button.scrollIntoView({ block: "start" }));
        await expect.poll(() => reachable(create)).toBe(true);
        await create.tap();
        await links.getByRole("link", { name: /Review the pilot.*Todo.*Studio/ }).waitFor();
        await expect.poll(() => nav.isVisible()).toBe(true);
      }
    } finally { await context.close(); }
  }, 30_000);

it("rolls back linked-task creation and safely retries link and load failures", async () => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore,
      ...parameters: Parameters<IDBObjectStore["put"]>) {
      if (sessionStorage.getItem("fail-link") &&
        parameters[0]?.table_name === "taskFragmentLinks") {
        throw new DOMException("Storage is full", "QuotaExceededError");
      }
      return put.apply(this, parameters);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await seedOrder(page);
    await page.goto(new URL("/fragments/follow-up", url).href);
    const links = detailView(page).locator("m-item-links");
    await links.getByRole("button", { name: "Create task…", exact: true }).click();
    expect(await selection(links, "Linked task project")).toBe("Field study");
    await links.getByLabel("Linked task title").fill("Review pilot results");
    await pick(combo(links, "Linked task project"), "Studio");
    await page.evaluate(() => sessionStorage.setItem("fail-link", "yes"));
    await links.getByRole("button", { name: "Create linked task", exact: true }).click();
    await links.getByText(/Could not create linked task/).waitFor();
    expect(await page.evaluate(async () => {
      const { getDB } = await (new Function("return import('/src/db.ts')")() as
        Promise<typeof import("./db")>);
      return (await (await getDB()).snapshot(["tasks"])).tasks.length;
    })).toBe(4);
    expect(await links.getByLabel("Linked task title").inputValue()).toBe("Review pilot results");
    await page.evaluate(() => sessionStorage.removeItem("fail-link"));
    await links.getByRole("button", { name: "Create linked task", exact: true }).dblclick();
    await links.getByRole("link", { name: /Review pilot results.*Todo.*Studio/ }).waitFor();
    await page.evaluate(() => sessionStorage.setItem("fail-link", "yes"));
    await links.getByRole("button", { name: "Unlink Review pilot results" }).click();
    await links.getByText(/Could not change link/).waitFor();
    await links.getByRole("link", { name: /Review pilot results/ }).waitFor();
    await page.evaluate(() => sessionStorage.removeItem("fail-link"));
    await links.getByRole("button", { name: "Unlink Review pilot results" }).click();
    await links.getByText("No linked tasks.").waitFor();
    await page.evaluate(async () => {
      const { getDB } = await (new Function("return import('/src/db.ts')")() as
        Promise<typeof import("./db")>);
      const db = await getDB();
      db.snapshot = new Proxy(db.snapshot, { apply(target, receiver, parameters) {
        if (sessionStorage.getItem("fail-links-load")) { throw new Error("Read unavailable"); }
        return Reflect.apply(target, receiver, parameters);
      } });
      sessionStorage.setItem("fail-links-load", "yes");
      await db.table("fragments").set("follow-up", { archived: true });
    });
    await links.getByText(/Could not load links/).waitFor();
    await page.evaluate(() => sessionStorage.removeItem("fail-links-load"));
    await links.getByRole("button", { name: "Retry loading links" }).click();
    await links.getByText("No linked tasks.").waitFor();
    await page.reload();
    await links.getByText("No linked tasks.").waitFor();
    await page.goto(new URL("/", url).href);
    await page.getByRole("link", { name: "Review pilot results", exact: true }).click();
    expect(await detailView(page).getByLabel("Description (optional)").inputValue()).toBe("");
    expect(await selection(detailView(page), "Project")).toBe("Studio");
  } finally { await context.close(); }
}, 30_000);

/** Fail the first exchange, then acknowledge the actual uploaded prefix on retry. */
async function uploadRetry(context: BrowserContext): Promise<() => number> {
  let uploads = 0;
  await context.route("**/v4/sync", async (route) => {
    if (++uploads === 1) { await route.abort(); return; }
    const request = route.request().postDataJSON();
    const response = { protocolVersion: 3, wireVersion: 4, tenantId: request.tenantId,
      clientId: request.clientId, baseServerVersion: request.lastSeenServerVersion,
      latestServerVersion: request.lastSeenServerVersion,
      lastMutationID: request.mutations.at(-1)?.id ?? request.clientLastMutationID,
      operations: [] };
    const responseHash = createHash("sha256").update(["3", response.clientId,
      String(response.baseServerVersion), String(response.latestServerVersion),
      String(response.lastMutationID)].join("|")).digest("hex");
    const scopeHash = createHash("sha256")
      .update([response.tenantId, responseHash].join("|")).digest("hex");
    await route.fulfill({ json: { ...response, responseHash, scopeHash } });
  });
  return () => uploads;
}

it("copies local relationships with both endpoints remapped and retries the captured snapshot",
  async () => {
    const context = await browser.newContext();
    const uploads = await uploadRetry(context);
    const page = await context.newPage();
    try {
      await seedOrder(page);
      const result = await page.evaluate(async () => {
        const { tenantData, taskFragmentKey } = await (new Function(
          "return import('/src/db.ts')")() as Promise<typeof import("./db")>);
        const { authClient } = await (new Function("return import('/src/auth.ts')")() as
          Promise<typeof import("./auth")>);
        authClient.getStoredUserID = () => "test-copy-user";
        authClient.getToken = async () => "test-token";
        const source = await tenantData.getLocal();
        await source.write(async (tx) => {
          for (const [taskId, fragmentId, linked] of [
            ["invite", "follow-up", true], ["book", "quote", false],
            ["missing", "quote", true],
          ] as const) {
            await tx.table("taskFragmentLinks").set(taskFragmentKey(taskId, fragmentId),
              { taskId, fragmentId, linked });
          }
          await tx.table("tasks").set("invite", {
            projectPosition: { projectId: "field", value: "8" },
          });
        });
        const target = await tenantData.get("team");
        await target.table("tasks").set("invite", { title: "Tenant-owned task",
          description: "tenant text", status: "done", createdAt: "2026-12-01" });
        const key = (id: string) => JSON.stringify([source.clientId, id]);
        let failed = false;
        try { await tenantData.addLocalWork("team"); } catch { failed = true; }
        const copied = await target.snapshot([
          "tasks", "fragments", "projects", "taskFragmentLinks",
        ]);
        await target.table("tasks").set(key("invite"), { title: "Edited in tenant" });
        await source.table("fragments").set("follow-up", { text: "Later local edit" });
        const message = await tenantData.addLocalWork("team");
        const retried = await target.snapshot(["tasks", "fragments", "taskFragmentLinks"]);
        const other = await tenantData.get("other-team");
        const isolated = await other.snapshot(["tasks", "fragments", "taskFragmentLinks"]);
        return { failed, message, copied, retried, isolated, key: key("invite"),
          project: key("field"), fragment: key("follow-up"), book: key("book"), quote: key("quote"),
          source: await source.table("fragments").get("follow-up") };
      });
      expect(result.failed).toBe(true);
      expect(uploads()).toBe(2);
      expect(result.message).toContain("uploaded");
      expect([result.copied.tasks.length, result.retried.tasks.length]).toEqual([5, 5]);
      expect(result.copied.tasks.find((task) => task._key === "invite")?.title)
        .toBe("Tenant-owned task");
      expect(result.copied.tasks.find((task) => task._key === result.key))
        .toMatchObject({ projectId: result.project,
          projectPosition: { projectId: result.project, value: "8" } });
      expect(result.retried.tasks.find((task) => task._key === result.key)?.title)
        .toBe("Edited in tenant");
      expect(result.retried.fragments.find((item) => item._key === result.fragment)?.text)
        .toBe("Follow-up questions");
      expect(result.retried.taskFragmentLinks).toEqual(expect.arrayContaining([
        { _key: JSON.stringify([result.key, result.fragment]),
          taskId: result.key, fragmentId: result.fragment, linked: true },
        { _key: JSON.stringify([result.book, result.quote]),
          taskId: result.book, fragmentId: result.quote, linked: false },
      ]));
      expect(result.retried.taskFragmentLinks).toHaveLength(2);
      expect(result.isolated).toEqual({ tasks: [], fragments: [], taskFragmentLinks: [] });
      expect(result.source?.text).toBe("Later local edit");
    } finally { await context.close(); }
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
    await add(page).click();
    await page.getByLabel("New task title").fill("Reward task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await notes()).toEqual([]);
    await page.getByRole("link", { name: "Reward task", exact: true }).click();
    const status = combo(detailView(page), "Status");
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
    expect(await selection(detailView(page), "Status")).toBe("Done");
  } finally { await context.close(); }
});
