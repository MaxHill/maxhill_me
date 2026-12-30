import { BindAttribute, MElement } from "@maxhill/web-component-utils";
import type { MInput } from "@maxhill/components/m-input";
import styles from "./index.css?inline";
import { html, nothing, render } from "lit-html";
import { globalStyleSheet } from "../../../styles/global-styles";
import { baseLayout, baseLayoutStyleSheet } from "../../shared/templates/base-layout";
import { get_DB } from "../../../db";
import {
  type HoleInput,
  newHole,
  type Round,
  type RoundHole,
  RoundService,
  summarizeRound,
  TIGER_FIVE,
  type TigerFiveCategory,
  tigerFiveMistakes,
} from "../round-service";
import { formatDate, formatToPar, scoreName } from "../format";
import { type PageCommand, PageCommands } from "../../shared/page-commands";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

const PARS = [3, 4, 5];

/** Tiger Five categories the player marks. The rest follow from par and score. */
const MANUAL: Partial<
  Record<TigerFiveCategory, { input: "threePutt" | "bogeyInside150" | "twoChips"; hint: string }>
> = {
  threePutt: { input: "threePutt", hint: "Took three or more putts" },
  bogeyInside150: { input: "bogeyInside150", hint: "Bogey with 150 or less in" },
  twoChips: { input: "twoChips", hint: "Chip did not reach the green" },
};

const AUTO_HINT: Partial<Record<TigerFiveCategory, string>> = {
  double: "From score: two or more over par",
  par5Bogey: "From score: over par on a par 5",
};

function scoreClass(hole: RoundHole): string {
  if (typeof hole.score !== "number") {
    return "";
  }
  const diff = hole.score - hole.par;
  if (diff <= -1) {
    return "score--under";
  }
  if (diff === 0) {
    return "score--par";
  }
  return diff === 1 ? "score--bogey" : "score--double";
}

/**
 * Score one round hole by hole: par, strokes, and Tiger Five mistakes.
 * Route: /rounds/:key
 *
 * @customElement
 * @tagname m-round-scorecard-page
 */
export class MRoundScorecardPage extends MElement {
  static tagName = "m-round-scorecard-page";

  @BindAttribute({ attribute: "round-key" })
  roundKey: string = "";

  private service!: RoundService;
  private unsubscribe: (() => void) | undefined;
  private round: Round | null = null;
  private holes: RoundHole[] = [];
  private activeHoleNumber: number | null = null;
  private loaded = false;
  private commands = new PageCommands();

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [globalStyleSheet, baseLayoutStyleSheet, baseStyleSheet];
  }

  async connectedCallback() {
    this.service = new RoundService(await get_DB());
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.service.subscribe(() => void this.reload());
    await this.reload();
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.commands.clear();
  }

  /** Reload from IndexedDB so local writes and synced edits render the same way. */
  private async reload() {
    const round = await this.service.getRound(this.roundKey);
    this.round = round;
    this.holes = round?.holes ?? [];
    this.loaded = true;

    const active = this.holes.find((hole) => hole.holeNumber === this.activeHoleNumber);
    if (!active) {
      // Open on the first unscored hole, or the last hole of a finished round.
      const next = this.holes.find((hole) => typeof hole.score !== "number") ?? this.holes.at(-1);
      this.activeHoleNumber = next?.holeNumber ?? null;
    }
    if (this.isConnected) {
      this.render();
    }
  }

  private get activeHole(): RoundHole | undefined {
    return this.holes.find((hole) => hole.holeNumber === this.activeHoleNumber);
  }

  private selectHole(holeNumber: number) {
    this.activeHoleNumber = holeNumber;
    this.render();
  }

  /**
   * Show an edit before IndexedDB finishes writing it. Otherwise a quick second
   * tap lands on buttons that are about to change, such as score options after
   * a par change. The reload after the write replaces this local copy.
   */
  private showLocally(holes: RoundHole[]) {
    this.holes = holes;
    this.render();
  }

  private async addHole() {
    const hole = newHole(this.roundKey, (this.holes.at(-1)?.holeNumber ?? 0) + 1);
    this.activeHoleNumber = hole.holeNumber;
    this.showLocally([...this.holes, hole]);
    await this.service.addHole(hole);
  }

  private async removeLastHole() {
    const hole = this.holes.at(-1);
    if (!hole || this.holes.length === 1) {
      return;
    }
    const message = `Remove hole ${hole.holeNumber} and its score?`;
    if (typeof hole.score === "number" && !confirm(message)) {
      return;
    }
    this.activeHoleNumber = this.holes.at(-2)!.holeNumber;
    this.showLocally(this.holes.slice(0, -1));
    await this.service.removeHole(hole);
  }

  private set(hole: RoundHole, input: HoleInput, value: number | boolean | null) {
    this.showLocally(this.holes.map((h) => (h._key === hole._key ? { ...h, [input]: value } : h)));
    void this.service.setHoleInput(hole, input, value);
  }

  private handleCourseNameChange = (e: Event) => {
    const value = String((e.target as MInput).value ?? "").trim();
    if (this.round && value !== this.round.courseName) {
      void this.service.setCourseName(this.round._key, value);
    }
  };

  /** Everything the scorecard does, for the command palette and keyboard. */
  private updateCommands() {
    if (!this.round || !this.isConnected) {
      this.commands.clear();
      return;
    }
    const hole = this.activeHole;
    this.commands.set([...(hole ? this.holeCommands(hole) : []), ...this.roundCommands()]);
  }

  private holeCommands(hole: RoundHole): PageCommand[] {
    const commands: PageCommand[] = [];
    const group = `Hole ${hole.holeNumber}`;
    for (let score = 1; score <= 9; score++) {
      commands.push({
        id: `score-${score}`,
        label: `Score ${score}: ${scoreName(score, hole.par)}`,
        group,
        keywords: "strokes",
        keys: String(score),
        run: () => this.set(hole, "score", score),
      });
    }
    if (typeof hole.score === "number") {
      commands.push({
        id: "clear-score",
        label: "Clear score",
        group,
        keys: "0",
        run: () => this.set(hole, "score", null),
      });
    }
    for (const par of PARS.filter((option) => option !== hole.par)) {
      commands.push({
        id: `par-${par}`,
        label: `Par ${par}`,
        group,
        run: () => this.set(hole, "par", par),
      });
    }
    for (const { category, label } of TIGER_FIVE) {
      const manual = MANUAL[category];
      if (manual) {
        commands.push({
          id: `tiger-${category}`,
          label: `${hole[manual.input] ? "Unmark" : "Mark"} ${label.toLowerCase()}`,
          group,
          keywords: `tiger five mistake ${manual.hint}`,
          run: () => this.set(hole, manual.input, !hole[manual.input]),
        });
      }
    }
    return commands;
  }

  private roundCommands(): PageCommand[] {
    const index = this.holes.findIndex((h) => h.holeNumber === this.activeHoleNumber);
    const previous = this.holes[index - 1];
    const next = this.holes[index + 1];
    const commands: PageCommand[] = [];
    commands.push(
      next
        ? {
            id: "next-hole",
            label: `Next hole (${next.holeNumber})`,
            group: "Round",
            keys: "n",
            run: () => this.selectHole(next.holeNumber),
          }
        : {
            id: "next-hole",
            label: `Add hole ${(this.holes.at(-1)?.holeNumber ?? 0) + 1}`,
            group: "Round",
            keys: "n",
            run: () => void this.addHole(),
          },
    );
    if (previous) {
      commands.push({
        id: "previous-hole",
        label: `Previous hole (${previous.holeNumber})`,
        group: "Round",
        keys: "p",
        run: () => this.selectHole(previous.holeNumber),
      });
    }
    for (const other of this.holes) {
      if (other.holeNumber !== this.activeHoleNumber) {
        commands.push({
          id: `hole-${other.holeNumber}`,
          label: `Go to hole ${other.holeNumber}`,
          group: "Round",
          run: () => this.selectHole(other.holeNumber),
        });
      }
    }
    commands.push({
      id: "course-name",
      label: "Edit course name",
      group: "Round",
      run: () => this.shadowRoot!.querySelector<MInput>(".course-name")?.focus(),
    });
    if (this.holes.length > 1) {
      commands.push({
        id: "remove-last-hole",
        label: `Remove hole ${this.holes.at(-1)!.holeNumber}`,
        group: "Round",
        run: () => void this.removeLastHole(),
      });
    }
    commands.push({
      id: "delete-round",
      label: "Delete round",
      group: "Round",
      run: () => void this.handleDeleteRound(),
    });
    return commands;
  }

  private handleDeleteRound = async () => {
    if (!this.round || !confirm("Delete this round and all its holes?")) {
      return;
    }
    await this.service.deleteRound(this.round._key);
    window.history.pushState({}, "", "/rounds");
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  /** The round's readout. Phones show it above the hole tabs, desktops in the summary. */
  private renderHud(placement: "phone" | "desktop") {
    const summary = summarizeRound(this.holes);
    return html`<dl class="readout hud hud--${placement}">
      <div><dt>To par</dt><dd>${summary.holesPlayed ? formatToPar(summary.toPar) : "–"}</dd></div>
      <div><dt>Strokes</dt><dd>${summary.strokes || "–"}</dd></div>
      <div><dt>Thru</dt><dd>${summary.holesPlayed}</dd></div>
      <div><dt>Tiger 5</dt><dd class="hud-value--tiger">${summary.tigerFive}</dd></div>
    </dl>`;
  }

  private renderHoleStrip() {
    return html`<nav class="hole-strip" aria-label="Holes">
      ${this.holes.map((hole) => {
        const mistakes = tigerFiveMistakes(hole).length;
        return html`<button
          type="button"
          class="hole-chip ${scoreClass(hole)}"
          aria-current=${hole.holeNumber === this.activeHoleNumber ? "true" : "false"}
          aria-label="Hole ${hole.holeNumber}"
          @click=${() => this.selectHole(hole.holeNumber)}
        >
          <span class="hole-chip-number">${hole.holeNumber}</span>
          <span class="hole-chip-score">${typeof hole.score === "number" ? hole.score : "·"}</span>
          ${mistakes
            ? html`<span class="hole-chip-mistakes" aria-hidden="true">${mistakes}</span>`
            : nothing}
        </button>`;
      })}
      <button
        type="button"
        class="hole-chip hole-chip--add"
        aria-label="Add hole"
        @click=${() => this.addHole()}
      >
        +
      </button>
    </nav>`;
  }

  private renderScorePicker(hole: RoundHole) {
    const score = typeof hole.score === "number" ? hole.score : null;
    const low = Math.max(1, hole.par - 2);
    const high = Math.max(hole.par + 3, score ?? 0);
    const options = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    return html`<div class="score-picker" role="group" aria-label="Score">
      ${options.map(
        (value) => html`<button
          type="button"
          class="score-option ${value === hole.par ? "score-option--par" : ""}"
          aria-pressed=${value === score ? "true" : "false"}
          @click=${() => this.set(hole, "score", value === score ? null : value)}
        >
          <span class="score-option-value">${value}</span>
          <span class="score-option-name">${scoreName(value, hole.par)}</span>
        </button>`,
      )}
      <button
        type="button"
        class="score-option score-option--more"
        aria-label="Higher score"
        @click=${() => this.set(hole, "score", high + 1)}
      >
        <span class="score-option-value">+</span>
        <span class="score-option-name">More</span>
      </button>
    </div>`;
  }

  private renderTigerFive(hole: RoundHole) {
    const mistakes = new Set(tigerFiveMistakes(hole));
    const atOrUnderPar = typeof hole.score === "number" && hole.score <= hole.par;
    return html`<ul class="tiger-list">
      ${TIGER_FIVE.map(({ category, label }) => {
        const manual = MANUAL[category];
        const on = mistakes.has(category);
        if (!manual) {
          return html`<li class="tiger-row tiger-row--auto" ?data-on=${on}>
            <span class="tiger-mark" aria-hidden="true">${on ? "✕" : ""}</span>
            <span class="tiger-text">
              <span class="tiger-label">${label}</span>
              <span class="tiger-hint">${AUTO_HINT[category]}</span>
            </span>
            <span class="tiger-state">${on ? "Yes" : "No"}</span>
          </li>`;
        }
        const disabled = category === "bogeyInside150" && atOrUnderPar;
        return html`<li>
          <button
            type="button"
            class="tiger-row"
            aria-pressed=${on ? "true" : "false"}
            ?disabled=${disabled}
            ?data-on=${on}
            @click=${() => this.set(hole, manual.input, !hole[manual.input])}
          >
            <span class="tiger-mark" aria-hidden="true">${on ? "✕" : ""}</span>
            <span class="tiger-text">
              <span class="tiger-label">${label}</span>
              <span class="tiger-hint">${disabled ? "Only counts over par" : manual.hint}</span>
            </span>
            <span class="tiger-state">${on ? "Yes" : "No"}</span>
          </button>
        </li>`;
      })}
    </ul>`;
  }

  private renderHole(hole: RoundHole) {
    const isLast = hole === this.holes.at(-1);
    const index = this.holes.indexOf(hole);
    const previous = this.holes[index - 1];
    const next = this.holes[index + 1];
    return html`<section class="hole-card" aria-label="Hole ${hole.holeNumber}">
      <header class="hole-header">
        <h2>Hole ${hole.holeNumber}</h2>
        ${isLast && this.holes.length > 1
          ? html`<button
              type="button"
              class="quiet-button"
              @click=${() => this.removeLastHole()}
            >
              Remove hole
            </button>`
          : nothing}
      </header>

      <div class="field">
        <span class="field-label" id="par-label">Par</span>
        <div class="segmented" role="group" aria-labelledby="par-label">
          ${PARS.map(
            (par) => html`<button
              type="button"
              aria-pressed=${hole.par === par ? "true" : "false"}
              @click=${() => hole.par !== par && this.set(hole, "par", par)}
            >
              ${par}
            </button>`,
          )}
        </div>
      </div>

      <div class="field">
        <span class="field-label">Score</span>
        ${this.renderScorePicker(hole)}
      </div>

      <div class="field">
        <span class="field-label">Tiger Five</span>
        ${this.renderTigerFive(hole)}
      </div>

      <div class="hole-nav">
        ${previous
          ? html`<button
              type="button"
              class="quiet-button"
              @click=${() => this.selectHole(previous.holeNumber)}
            >
              ← Hole ${previous.holeNumber}
            </button>`
          : html`<span></span>`}
        <button
          type="button"
          class="button"
          @click=${() => (next ? this.selectHole(next.holeNumber) : this.addHole())}
        >
          ${next ? `Hole ${next.holeNumber} →` : `Next: hole ${hole.holeNumber + 1} →`}
        </button>
      </div>
    </section>`;
  }

  /** Desktop only: every hole's par, score, and Tiger Five count at a glance. */
  private renderHoleList() {
    const summary = summarizeRound(this.holes);
    return html`<table class="hole-list">
      <caption class="visually-hidden">Holes</caption>
      <thead>
        <tr>
          <th scope="col">Hole</th>
          <th scope="col">Par</th>
          <th scope="col">Score</th>
          <th scope="col">T5</th>
        </tr>
      </thead>
      <tbody>
        ${this.holes.map((hole) => {
          const scored = typeof hole.score === "number";
          const diff = scored ? hole.score! - hole.par : 0;
          const mistakes = tigerFiveMistakes(hole).length;
          const current = hole.holeNumber === this.activeHoleNumber;
          return html`<tr ?data-active=${current}>
            <td>
              <button
                type="button"
                class="hole-link"
                aria-current=${current ? "true" : "false"}
                aria-label="Hole ${hole.holeNumber}"
                @click=${() => this.selectHole(hole.holeNumber)}
              >
                ${hole.holeNumber}
              </button>
            </td>
            <td>${hole.par}</td>
            <td ?data-under=${scored && diff < 0} ?data-over=${scored && diff > 0}>
              ${scored ? hole.score : "–"}
            </td>
            <td ?data-on=${mistakes > 0}>${mistakes || ""}</td>
          </tr>`;
        })}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td>${summary.holesPlayed ? summary.strokes - summary.toPar : "–"}</td>
          <td>${summary.strokes || "–"}</td>
          <td>${summary.tigerFive || ""}</td>
        </tr>
      </tfoot>
    </table>`;
  }

  private renderBreakdown() {
    const { byCategory, tigerFive } = summarizeRound(this.holes);
    return html`<section class="breakdown" aria-label="Tiger Five this round">
      <h2>Tiger Five this round <span class="breakdown-total">${tigerFive}</span></h2>
      <dl class="breakdown-list">
        ${TIGER_FIVE.map(
          ({ category, label }) => html`<div
            class="breakdown-row"
            ?data-on=${byCategory[category] > 0}
          >
            <dt>${label}</dt>
            <dd>${byCategory[category]}</dd>
          </div>`,
        )}
      </dl>
    </section>`;
  }

  private render() {
    if (!this.loaded) {
      return;
    }
    const round = this.round;
    const hole = this.activeHole;
    render(
      baseLayout({
        submenu: html`
          <a href="/rounds">← All rounds</a>
          ${round ? html`<span class="round-date">${formatDate(round.startedAt)}</span>` : nothing}
        `,
        content: round
          ? html`
              <m-input
                class="course-name"
                aria-label="Course name"
                placeholder="Course name"
                .value=${round.courseName}
                @change=${this.handleCourseNameChange}
              ></m-input>
              ${this.renderHud("phone")} ${this.renderHoleStrip()}
              <div class="scorecard-layout">
                ${hole ? this.renderHole(hole) : html`<span></span>`}
                <aside class="scorecard-summary" aria-label="Round summary">
                  ${this.renderHud("desktop")} ${this.renderHoleList()} ${this.renderBreakdown()}
                  <div class="danger">
                    <button
                      type="button"
                      class="quiet-button"
                      data-tone="destructive"
                      @click=${this.handleDeleteRound}
                    >
                      Delete round
                    </button>
                  </div>
                </aside>
              </div>
            `
          : html`<m-empty-state
              title="$ rounds --show"
              message="This round does not exist."
            ></m-empty-state>`,
      }),
      this.shadowRoot!,
    );
    this.updateCommands();
  }
}

export default MRoundScorecardPage;
