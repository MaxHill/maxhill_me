import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let browser: Browser;
let url: string;

async function selectStatus(page: Page, value: "Todo" | "Done") {
  await page.locator("m-combobox[name=status]:visible input").click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await page.locator("input[name=title]:visible").first().focus();
}

it("organizes project tasks and preserves global tasks and project metadata", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.goto(url);
    await page.getByLabel("New task title").fill("Global note");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Website launch");
    await page.getByLabel("Project description (optional)").fill("Prepare the next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Website launch", exact: true }).waitFor();
    const projectPath = new URL(page.url()).pathname;
    await page.getByLabel("Project title (required)").fill("Website relaunch");
    await page.getByLabel("Project description (optional)").fill("Updated scope");
    await page.getByRole("heading", { name: "Website relaunch", exact: true }).waitFor();
    await page.getByLabel("New task title").fill("Publish site");
    await page.getByRole("button", { name: "Add task" }).click();
    await page.getByRole("link", { name: "Publish site", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Global note", exact: true }).count()).toBe(0);
    await page.getByRole("link", { name: "Global tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "Publish site", exact: true }).count()).toBe(0);
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await page.locator("m-task-page").getByLabel("Project", { exact: true })
      .selectOption({ label: "Website relaunch" });
    await page.goto(new URL(projectPath, url).href);
    await page.getByRole("link", { name: "Global note", exact: true }).waitFor();
    expect(await page.getByLabel("Project description (optional)").inputValue())
      .toBe("Updated scope");
    await page.getByRole("link", { name: "Global note", exact: true }).click();
    await page.locator("m-task-page").getByLabel("Project", { exact: true })
      .selectOption({ label: "Global task" });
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
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByLabel("Project title (required)").fill("Next release");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Next release", exact: true }).waitFor();
    const projectPath = new URL(page.url()).pathname;
    await details.click();
    const project = page.locator("m-task-add").getByLabel("Project", { exact: true });
    const key = await project.inputValue();
    expect(key).toBe(projectPath.split("/").at(-1));
    await project.selectOption({ label: "Global task" });
    await title.fill("Global from project");
    await page.locator("m-task-add textarea").fill("First line\nSecond line");
    await title.press("Escape");
    expect(await details.getAttribute("aria-expanded")).toBe("false");
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    expect(await page.locator("m-task-add").count()).toBe(1);
    expect(await title.inputValue()).toBe("Global from project");
    await details.click();
    expect(await page.locator("m-task-add textarea").inputValue()).toBe("First line\nSecond line");
    expect(await project.inputValue()).toBe("");
    await page.locator("m-task-add textarea").press("Control+Enter");
    await expect.poll(() => title.inputValue()).toBe("");
    await details.click();
    await project.selectOption(key);
    await title.fill("Selected project task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await expect.poll(() => title.inputValue()).toBe("");
    await page.getByRole("link", { name: "Global tasks", exact: true }).click();
    await page.getByRole("link", { name: "Global from project" }).waitFor();
    expect(await page.getByRole("link", { name: "Selected project task" }).count()).toBe(0);
    await page.getByRole("link", { name: "Global from project" }).click();
    expect(await page.locator("m-task-page textarea").inputValue()).toBe("First line\nSecond line");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByRole("link", { name: "Next release", exact: false }).click();
    await page.getByRole("link", { name: "Selected project task", exact: true }).waitFor();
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
    await expect.poll(() => page.locator("m-task-add").evaluate((bar) =>
      Math.round(bar.getBoundingClientRect().bottom))).toBe(430);
    const details = page.locator("#task-add-details");
    expect(await details.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    expect(await details.evaluate((node) => node.getBoundingClientRect().right <= innerWidth))
      .toBe(true);
    await page.locator("m-task-add").getByLabel("Project", { exact: true })
      .selectOption({ label: "Global task" });
    await page.getByRole("button", { name: "Clear draft", exact: true }).tap();
    expect(await title.evaluate((input) => input === document.activeElement)).toBe(true);
    for (const collapse of [false, true]) {
      if (collapse) { await title.press("Escape"); }
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.locator(".task-row").last().evaluate((row) =>
        row.getBoundingClientRect().bottom <= document.querySelector("m-task-add")!
          .getBoundingClientRect().top)).toBe(true);
    }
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
    const status = page.locator("m-combobox[name=status]:visible");
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await page.mouse.move(0, 0);
    await status.locator("input").focus();
    await expect.poll(() => status.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("End");
    await expect.poll(() => status.locator('m-option[value="done"]').getAttribute("focused"))
      .toBe("");
    await page.keyboard.press("Enter");
    expect(await status.locator("input").inputValue()).toBe("Done");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.getByRole("link", { name: "Review launch notes" }).click();
    const editTitle = page.getByLabel("Title (required)");
    await editTitle.fill("Review revised launch notes");
    await expect.poll(() => page.locator("m-task-page .save-status").textContent())
      .toContain("Saved");
    await selectStatus(page, "Todo");
    await page.locator("textarea[name=description]:visible").fill("");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    expect(await page.locator(".task-link").textContent()).toContain("Review revised");
    expect(await page.locator(".task-description").count()).toBe(0);
    await page.reload();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await editTitle.fill("");
    await page.locator("textarea[name=description]:visible")
      .fill("Description without replacing title");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("link", { name: "Review revised launch notes" }).click();
    expect(await editTitle.inputValue()).toBe("Review revised launch notes");
    expect(await page.locator("textarea[name=description]:visible").inputValue())
      .toBe("Description without replacing title");
    await page.getByRole("link", { name: "All tasks" }).click();
    await page.getByRole("button", { name: "Mark Review revised launch notes done" }).click();
    await page.locator('[data-status="done"] .task-link').waitFor();
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await selectStatus(page, "Done");
    await page.getByRole("button", { name: "Clear draft", exact: true }).click();
    expect(await status.locator("input").inputValue()).toBe("Todo");
    await title.fill("Second task");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await page.locator('[data-status="todo"] .task-link').waitFor();
    await page.goto(new URL("/t/10000000-0000-4000-8000-000000000001", url).href);
    await page.getByText("Sign in to open this tenant. You can still edit local work.").waitFor();
    expect(await page.locator(".task-link").count()).toBe(0);
    await page.goto(new URL("/local", url).href);
    await page.getByRole("link", { name: "Second task", exact: true }).waitFor();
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
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    await page.getByLabel("New task title").fill("Reward task");
    await selectStatus(page, "Done");
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    await expect.poll(notes).toEqual([523.25, 654.0625, 784.875, 1046.5]);
    await page.getByRole("link", { name: "Reward task", exact: true }).click();
    const status = page.locator("m-combobox[name=status]:visible");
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
