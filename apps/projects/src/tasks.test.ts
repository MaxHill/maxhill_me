import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let browser: Browser;
let url: string;

async function selectStatus(page: Page, value: "Todo" | "Done") {
  await page.locator("m-combobox[name=status] input").click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await page.locator("input[name=title]").focus();
}

it("organizes project tasks and preserves global tasks and project metadata", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    await page.getByLabel("Title (required)", { exact: true }).fill("Global note");
    await page.getByRole("button", { name: "Create task" }).click();
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Website launch");
    await page.getByLabel("Project description (optional)").fill("Prepare the next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Website launch", exact: true }).waitFor();
    const projectPath = new URL(page.url()).pathname;
    await page.getByLabel("Project title (required)").fill("Website relaunch");
    await page.getByLabel("Project description (optional)").fill("Updated scope");
    await page.getByRole("heading", { name: "Website relaunch", exact: true }).waitFor();
    await page.getByRole("button", { name: "New task", exact: true }).click();
    await page.getByLabel("Title (required)", { exact: true }).fill("Publish site");
    await page.getByRole("button", { name: "Create task" }).click();
    await page.getByRole("link", { name: "Publish site", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Global note", exact: true }).count()).toBe(0);
    await page.getByRole("link", { name: "Global tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Publish site", exact: true }).count()).toBe(0);
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await page.getByLabel("Project", { exact: true }).selectOption({ label: "Website relaunch" });
    await page.goto(new URL(projectPath, url).href);
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    expect(await page.getByLabel("Project description (optional)").inputValue())
      .toBe("Updated scope");
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await page.getByLabel("Project", { exact: true }).selectOption({ label: "Global task" });
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("button", { name: "Mark Global note done" }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.reload();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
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

it("creates, edits and reopens tasks with both statuses using durable local data", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const title = page.getByLabel("Title (required)");
    await title.fill("   ");
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    expect(await page.getByRole("dialog", { name: "New task" }).evaluate((node) =>
      (node as HTMLDialogElement).open)).toBe(true);
    await title.fill("Review launch notes");
    await page.getByLabel("Description (optional)").fill("Check the scope and examples.");
    const status = page.locator("m-combobox[name=status]");
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await page.mouse.move(0, 0);
    await status.locator("input").focus();
    await expect.poll(() => status.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("End");
    await expect.poll(() => status.locator('m-option[value="done"]').getAttribute("focused"))
      .toBe("");
    await page.keyboard.press("Enter");
    expect(await status.locator("input").inputValue()).toBe("Done");
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.getByRole("link", { name: "Review launch notes" }).click();
    await title.fill("Review revised launch notes");
    await expect.poll(() => page.locator(".save-status").textContent()).toContain("Saved");
    await selectStatus(page, "Todo");
    await page.getByLabel("Description (optional)").fill("");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await page.locator(".task-link").textContent()).toContain("Review revised");
    expect(await page.locator(".task-description").count()).toBe(0);
    await page.reload();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await title.inputValue()).toBe("Review revised launch notes");
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await title.fill("");
    await page.getByLabel("Description (optional)").fill("Description without replacing title");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await title.inputValue()).toBe("Review revised launch notes");
    expect(await page.getByLabel("Description (optional)").inputValue())
      .toBe("Description without replacing title");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("button", { name: "Mark Review revised launch notes done" }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.getByRole("button", { name: "New task", exact: true }).click();
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await selectStatus(page, "Done");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "New task", exact: true }).click();
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await title.fill("Second task");
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    await page.goto(new URL("/t/10000000-0000-4000-8000-000000000001", url).href);
    await page.getByText("Sign in to open this tenant. You can still edit local work.").waitFor();
    expect(await page.locator(".task-link").count()).toBe(0);
    await page.goto(new URL("/local", url).href);
    await page.getByRole("link", { name: "Second task", exact: true }).waitFor();
    expect(await page.locator(".task-link").count()).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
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
    await page.getByRole("button", { name: "New task", exact: true }).click();
    await page.waitForTimeout(400);
    await reset();
    await page.locator("m-combobox[name=status] input").focus();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect.poll(peak).toBeGreaterThan(0.005);
  } finally {
    await context.close();
  }
});

it("rewards Done transitions, including creation, but not Todo or muted changes", async () => {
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
    await page.getByRole("button", { name: "New task", exact: true }).click();
    await page.getByLabel("Title (required)").fill("Reward task");
    await selectStatus(page, "Done");
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await expect.poll(notes).toEqual([523.25, 654.0625, 784.875, 1046.5]);
    await page.getByRole("link", { name: "Reward task", exact: true }).click();
    const status = page.locator("m-combobox[name=status]");
    await selectStatus(page, "Todo");
    await selectStatus(page, "Done");
    await expect.poll(async () => (await notes()).length).toBe(8);
    await page.getByRole("button", { name: "Mute sounds", exact: true }).click();
    await selectStatus(page, "Todo");
    await selectStatus(page, "Done");
    await page.waitForTimeout(300);
    expect((await notes()).length).toBe(8);
    await page.reload();
    await status.waitFor();
    expect(await notes()).toEqual([]);
    expect(await status.locator("input").inputValue()).toBe("Done");
  } finally { await context.close(); }
});
