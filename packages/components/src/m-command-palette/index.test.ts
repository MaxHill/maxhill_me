import { expect, html, fixture } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import { MCommandPalette } from "./index";
import { MCommand } from "../m-command";

MCommandPalette.define();
MCommand.define();

type Ran = string[];

function addCommand(label: string, attributes: Record<string, string>, ran: Ran): MCommand {
  const command = document.createElement("m-command") as MCommand;
  command.textContent = label;
  for (const [name, value] of Object.entries(attributes)) {
    command.setAttribute(name, value);
  }
  if (!command.hasAttribute("command")) {
    command.customCommand = () => ran.push(label);
  }
  document.body.append(command);
  return command;
}

function labels(palette: MCommandPalette): string[] {
  const nodes = palette.shadowRoot!.querySelectorAll(".option .label");
  return Array.from(nodes, (label) => label.textContent!);
}

function headings(palette: MCommandPalette): string[] {
  const nodes = palette.shadowRoot!.querySelectorAll(".group-label");
  return Array.from(nodes, (label) => label.textContent!);
}

function input(palette: MCommandPalette): HTMLInputElement {
  return palette.shadowRoot!.querySelector("input")!;
}

async function type(palette: MCommandPalette, text: string): Promise<void> {
  input(palette).focus();
  await sendKeys({ type: text });
}

function addCommands(ran: Ran): MCommand[] {
  return [
    addCommand("Go to rounds", { "data-group": "Navigation" }, ran),
    addCommand("Go to bag", { "data-group": "Navigation" }, ran),
    addCommand("Dark theme", { "data-group": "Theme", "data-keywords": "appearance night" }, ran),
    addCommand("Light theme", { "data-group": "Theme" }, ran),
    addCommand("Secret", { hidden: "" }, ran),
    addCommand("Open palette", { command: "show-modal", commandfor: "#palette" }, ran),
  ];
}

// Suite registration groups independent tests, not runtime logic.
// oxlint-disable-next-line max-lines-per-function
describe("m-command-palette", () => {
  let ran: Ran;
  let commands: MCommand[];
  let palette: MCommandPalette;

  beforeEach(async () => {
    localStorage.removeItem("m-command-palette-recent");
    ran = [];
    palette = await fixture<MCommandPalette>(
      html`<m-command-palette id="palette"></m-command-palette>`,
    );
    commands = addCommands(ran);
  });

  afterEach(() => {
    palette.close();
    commands.forEach((command) => command.remove());
  });

  it("is accessible when open", async () => {
    palette.show();
    // Tests run without the design tokens, so colors are checked on the site instead.
    await expect(palette).to.be.accessible({ ignoredRules: ["color-contrast"] });
  });

  it("lists the page's commands under their groups, leaving out hidden ones and itself", () => {
    palette.show();
    expect(headings(palette)).to.deep.equal(["Navigation", "Theme"]);
    expect(labels(palette)).to.deep.equal([
      "Go to rounds", "Go to bag", "Dark theme", "Light theme",
    ]);
  });

  it("ranks matches best first and highlights the matched letters", async () => {
    palette.show();
    await type(palette, "light");
    expect(labels(palette)).to.deep.equal(["Light theme"]);
    expect(palette.shadowRoot!.querySelector(".option mark")!.textContent).to.equal("Light");

    input(palette).value = "";
    await type(palette, "theme dark");
    expect(labels(palette)[0]).to.equal("Dark theme");
  });

  it("matches keywords and groups after labels", async () => {
    palette.show();
    await type(palette, "night");
    expect(labels(palette)).to.deep.equal(["Dark theme"]);
  });

  it("says when nothing matches", async () => {
    palette.show();
    await type(palette, "zzzz");
    const empty = palette.shadowRoot!.querySelector<HTMLElement>(".empty")!;
    expect(empty.hidden).to.equal(false);
    expect(empty.textContent).to.contain("zzzz");
  });

  it("runs the chosen command with the arrow keys and Enter, then closes", async () => {
    const runs: string[] = [];
    palette.addEventListener("m-command-palette-run", (event) => {
      runs.push((event as CustomEvent).detail.command.textContent);
    });
    palette.show();
    input(palette).focus();
    await sendKeys({ press: "ArrowDown" });
    await sendKeys({ press: "ArrowDown" });
    await sendKeys({ press: "ArrowUp" });
    await sendKeys({ press: "Enter" });
    expect(ran).to.deep.equal(["Go to bag"]);
    expect(runs).to.deep.equal(["Go to bag"]);
    expect(palette.open).to.equal(false);
  });

  it("wraps from the first command to the last", async () => {
    palette.show();
    input(palette).focus();
    await sendKeys({ press: "ArrowUp" });
    await sendKeys({ press: "Enter" });
    expect(ran).to.deep.equal(["Light theme"]);
  });

  it("clears the search on the first Escape and closes on the second", async () => {
    palette.show();
    await type(palette, "bag");
    await sendKeys({ press: "Escape" });
    expect(palette.open).to.equal(true);
    expect(input(palette).value).to.equal("");
    expect(labels(palette)).to.have.length(4);
    await sendKeys({ press: "Escape" });
    expect(palette.open).to.equal(false);
  });

  it("shows recently run commands first, even after the page's commands are replaced", async () => {
    palette.show();
    await type(palette, "light");
    await sendKeys({ press: "Enter" });
    // A navigation brings new command elements with new generated ids.
    commands.forEach((command) => command.remove());
    commands = addCommands(ran);
    palette.show();
    expect(headings(palette)[0]).to.equal("Recent");
    expect(labels(palette)).to.deep.equal([
      "Light theme", "Go to rounds", "Go to bag", "Dark theme",
    ]);
  });

  it("opens and closes with its shortcut, even from the search field", async () => {
    await sendKeys({ press: "Control+k" });
    expect(palette.open).to.equal(true);
    await sendKeys({ press: "Control+k" });
    expect(palette.open).to.equal(false);
  });

  it("opens from an invoker button", async () => {
    const button = await fixture<HTMLButtonElement>(
      html`<button commandfor="palette" command="--show">Commands</button>`,
    );
    button.click();
    expect(palette.open).to.equal(true);
  });

  it("does not run single-key shortcuts while typing a search", async () => {
    const shortcut = addCommand("Shortcut", { keys: "g" }, ran);
    commands.push(shortcut);
    palette.show();
    await type(palette, "g");
    expect(ran).to.deep.equal([]);
  });
});
