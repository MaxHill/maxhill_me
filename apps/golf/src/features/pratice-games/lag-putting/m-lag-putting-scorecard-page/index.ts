import { BindAttribute, MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { globalStyleSheet } from "../../../../styles/global-styles";
import {
  baseLayout,
  baseLayoutStyleSheet,
} from "../../../shared/templates/base-layout";
import { get_DB } from "../../../../db";
import { LagPuttingGameService } from "../lag-putting-service";
import type { LagPuttingGame, PuttResult } from "../lag-putting-service";
import type { MListboxChangeEvent } from "@maxhill/components/m-listbox";
import { PageCommands } from "../../../shared/page-commands";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);


/** Result picker rows: value, CSS class, distance label, score name. */
const RESULT_OPTIONS = [
  ["+3m-long","tripple-bogey","↑ 3m","Triple Bogey"],
  ["2-3m-long","double-bogey","↑ 2-3m","Double Bogey"],
  ["1-2m-long","bogey","↑ 1-2m","Bogey"],
  ["0.5-1m-long","par","↑ 0.5-1m","Par"],
  ["0-0.5m-long","birdie","↑ 0-0.5m","Birdie"],
  ["holed","holed","Holed","Eagle"],
  ["0-0.5m-short","birdie","↓ 0-0.5m","Birdie"],
  ["0.5-1m-short","par","↓ 0.5-1m","Par"],
  ["1-2m-short","bogey","↓ 1-2m","Bogey"],
  ["2-3m-short","double-bogey","↓ 2-3m","Double Bogey"],
  ["+3m-short","tripple-bogey","↓ 3m","Triple Bogey"],
];
/**
 * Record score for a specific game
 *
 * @customElement
 * @tagname m-lag-putting-scorecard-page
 */
export class MLagPuttingScorecardPage extends MElement {
  static tagName = "m-lag-putting-scorecard-page";

  @BindAttribute({ attribute: "game-key" })
  gameKey: string = "";
  currentGame: LagPuttingGame | null = null;
  private commands = new PageCommands();

  lagPuttingGameService!: LagPuttingGameService;
  private unsubscribe!: () => void;
  private puttsContainerRef = createRef<HTMLDivElement>();
  private navStripRef = createRef<HTMLElement>();
  private scrollObserver: IntersectionObserver | null = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [
      globalStyleSheet,
      baseLayoutStyleSheet,
      baseStyleSheet,
    ];
  }

  async connectedCallback() {
    const db = await get_DB();
    this.lagPuttingGameService = new LagPuttingGameService(db);

    await this.reloadGame();

    this.unsubscribe = this.lagPuttingGameService.subscribe(() => {
      void this.handleGameChanged();
    });

    this.render();
    this.setupScrollObserver();
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.scrollObserver?.disconnect();
    this.commands.clear();
  }

  /** Reload from IDB so local writes and remote sync both refresh the HUD. */
  private async reloadGame(): Promise<void> {
    if (!this.gameKey) {
      this.currentGame = null;
      return;
    }
    this.currentGame = await this.lagPuttingGameService.getGame(this.gameKey);
  }

  private handleGameChanged = async (): Promise<void> => {
    await this.reloadGame();
    if (!this.isConnected) {
      return;
    }
    // lit-html diffs the HUD/options. Do not rebuild the scroll observer:
    // the 18 putt cards keep the same nodes for the life of this page.
    this.render();
  };

  /**
   * Bind once after the first render. Score updates do not replace putt cards,
   * so rebinding on every change is wasted work.
   */
  private setupScrollObserver() {
    if (this.scrollObserver) {
      return;
    }

    const container = this.puttsContainerRef.value;
    const nav = this.navStripRef.value;
    if (!container || !nav) {
      return;
    }

    this.scrollObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);

        if (visible.length === 0) {
          return;
        }

        const mostVisible = visible[0].target as HTMLElement;
        const puttId = mostVisible.id; // "putt-1", "putt-2", etc.

        // Mark the putt in both the phone tabs and the desktop scorecard.
        // Neither binds these attributes, so renders leave them alone.
        const markers = this.shadowRoot!.querySelectorAll<HTMLElement>("[data-putt-target]");
        for (const marker of markers) {
          const active = marker.dataset.puttTarget === puttId;
          marker.toggleAttribute("data-active", active);
          if (marker.classList.contains("putt-row")) {
            marker.setAttribute("aria-current", active ? "true" : "false");
          }
          if (active && marker.offsetParent) {
            marker.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
          }
        }
      },
      {
        root: container,
        threshold: 0.5,
      },
    );

    const puttCards = container.querySelectorAll(".putt-card");
    puttCards.forEach((card) => this.scrollObserver!.observe(card));
  }

  handleNavClick = (e: MouseEvent) => {
    e.preventDefault();
    const target = e.target as HTMLAnchorElement;
    if (target.tagName !== "A" || !target.hash) {
      return;
    }

    const targetId = target.hash.slice(1);
    const targetElement = this.shadowRoot?.getElementById(targetId);

    if (targetElement) {
      const prefersReducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      targetElement.scrollIntoView({
        behavior: prefersReducedMotion ? "instant" : "smooth",
        block: "nearest",
        inline: "start",
      });
    }
  };

  handleChange = async (e: MListboxChangeEvent) => {
    if (!e.detail.option || !this.currentGame) {
      return;
    }

    const puttIndexStr = (e.target as HTMLElement).getAttribute(
      "data-putt-index",
    );
    if (!puttIndexStr) {
      console.error("No putt index found on target");
      return;
    }

    await this.recordResult(parseInt(puttIndexStr, 10), e.detail.option.value);
  };

  private async recordResult(puttIndex: number, optionValue: string) {
    if (!this.currentGame) {
      return;
    }
    const result = this.parsePuttResult(optionValue);
    if (!result) {
      return;
    }
    const currentResult = this.currentGame.putts[puttIndex].result;
    if (
      currentResult &&
      currentResult.outcome === result.outcome &&
      ("leave" in currentResult ? currentResult.leave : undefined) ===
        ("leave" in result ? result.leave : undefined)
    ) {
      return;
    }

    this.currentGame.putts[puttIndex].result = result;
    this.render();

    try {
      await this.lagPuttingGameService.recordPuttResult(
        this.currentGame._key,
        puttIndex,
        result,
      );
    } catch (error) {
      console.error("Failed to save putt result:", error);
      // Re-load authoritative state if the write failed.
      await this.handleGameChanged();
    }
  }

  private goToPutt(index: number) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.shadowRoot?.getElementById(`putt-${index + 1}`)?.scrollIntoView({
      behavior: reducedMotion ? "instant" : "smooth",
      block: "nearest",
      inline: "start",
    });
  }

  /** Record results and move between putts from the command palette. */
  private updateCommands() {
    const putts = this.currentGame?.putts ?? [];
    const open = putts.findIndex((putt) => putt.result === null);
    const current = open === -1 ? putts.length - 1 : open;
    if (!this.isConnected || current < 0) {
      this.commands.clear();
      return;
    }
    const group = `Putt ${current + 1}`;
    this.commands.set([
      ...RESULT_OPTIONS.map(([value, , label, scoreName]) => ({
        id: `result-${value}`,
        label: `${label}: ${scoreName}`,
        group,
        keywords: `record result ${value.includes("long") ? "long past" : ""}${
          value.includes("short") ? "short" : ""
        }`,
        run: async () => {
          await this.recordResult(current, value);
          const next = this.currentGame?.putts.findIndex((putt) => putt.result === null) ?? -1;
          if (next !== -1) {
            this.goToPutt(next);
          }
        },
      })),
      ...putts.map((_, index) => ({
        id: `go-to-putt-${index + 1}`,
        label: `Go to putt ${index + 1}`,
        group: "Lag putting game",
        run: () => this.goToPutt(index),
      })),
    ]);
  }

  private parsePuttResult(optionValue: string): PuttResult | undefined {
    let result: PuttResult;
    switch (optionValue) {
      case "+3m-long": {
        result = { outcome: "+3m", leave: "long" };
        break;
      }
      case "2-3m-long": {
        result = { outcome: "2-3m", leave: "long" };
        break;
      }
      case "1-2m-long": {
        result = { outcome: "1-2m", leave: "long" };
        break;
      }
      case "0.5-1m-long": {
        result = { outcome: "0.5-1m", leave: "long" };
        break;
      }
      case "0-0.5m-long": {
        result = { outcome: "0-0.5m", leave: "long" };
        break;
      }

      case "holed": {
        result = { outcome: "holed" };
        break;
      }

      case "0-0.5m-short": {
        result = { outcome: "0-0.5m", leave: "short" };
        break;
      }
      case "0.5-1m-short": {
        result = { outcome: "0.5-1m", leave: "short" };
        break;
      }
      case "1-2m-short": {
        result = { outcome: "1-2m", leave: "short" };
        break;
      }
      case "2-3m-short": {
        result = { outcome: "2-3m", leave: "short" };
        break;
      }
      case "+3m-short": {
        result = { outcome: "+3m", leave: "short" };
        break;
      }

      default: {
        console.error("Unknown option value:", optionValue);
        return; // or throw an error
      }
    }

    return result;
  }

  private getListboxValue(putt: LagPuttingGame["putts"][0]): string {
    if (!putt.result) {
      return "";
    }
    if (putt.result.outcome === "holed") {
      return "holed";
    }
    return `${putt.result.outcome}-${putt.result.leave}`;
  }

  private formatRoundDate(createdAt: string | undefined): string {
    if (!createdAt) {
      return "—";
    }
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) {
      return "—";
    }
    return date.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  private formatScore(score: number): string {
    if (score === 0) {
      return "E";
    }
    return score > 0 ? `+${score}` : `${score}`;
  }

  private getScoreClass(putt: LagPuttingGame["putts"][0]): string {
    if (!putt.result) {
      return "";
    }
    switch (putt.result.outcome) {
      case "holed":
        return "nav--holed";
      case "0-0.5m":
        return "nav--birdie";
      case "0.5-1m":
        return "nav--par";
      case "1-2m":
        return "nav--bogey";
      case "2-3m":
        return "nav--double-bogey";
      case "+3m":
        return "nav--tripple-bogey";
      default:
        return "";
    }
  }

  private renderResultPicker(putt: LagPuttingGame["putts"][0], index: number) {
    return html`<m-listbox
      variant="tags"
      aria-label="Putt result"
      data-putt-index="${index}"
      @m-listbox-change="${this.handleChange}"
    >
      ${RESULT_OPTIONS.map(([value, className, label, scoreName]) => html`
        <m-option value=${value} class=${className}
          ?selected=${this.getListboxValue(putt) === value}>
          <span class="led" aria-hidden="true"></span><span>${label}</span
          ><span class="score-name">${scoreName}</span>
        </m-option>
      `)}
    </m-listbox>`;
  }

  private renderScores(game: LagPuttingGame) {
    const outScore = this.lagPuttingGameService.calculateOutScore(game.putts);
    const inScore = this.lagPuttingGameService.calculateInScore(game.putts);
    const totalScore = this.lagPuttingGameService.calculateTotalScore(
      game.putts,
    );
    return html`<dl class="readout hud">
      <div><dt>Out</dt><dd>${this.formatScore(outScore)}</dd></div>
      <div><dt>In</dt><dd>${this.formatScore(inScore)}</dd></div>
      <div><dt>Total</dt><dd class="hud-value--total">${this.formatScore(totalScore)}</dd></div>
    </dl>`;
  }

  /** Phone putt tabs, colored by result; the desktop scorecard replaces them. */
  private renderNavStrip(game: LagPuttingGame) {
    return html`<nav
      class="nav-strip"
      aria-label="Putt navigation"
      ${reference(this.navStripRef)}
      @click="${this.handleNavClick}"
    >
      ${game.putts.map(
        (putt, index) => html`
          <a
            href="${`#putt-${index + 1}`}"
            data-putt-target="${`putt-${index + 1}`}"
            class="${this.getScoreClass(putt)}"
            ?data-completed="${putt.result !== null}"
            >${index + 1}</a
          >
        `,
      )}
    </nav>`;
  }

  /** Desktop only: all 18 putts; pressing one scrolls the result keys to it. */
  private renderPuttTable(game: LagPuttingGame) {
    return html`<section class="putt-table" aria-label="Scorecard">
      <div class="putt-table-head" aria-hidden="true">
        <span>#</span><span>Dist.</span><span>Result</span><span>Score</span>
      </div>
      <ol>
        ${game.putts.map((putt, index) => {
          const option = RESULT_OPTIONS.find(([value]) => value === this.getListboxValue(putt));
          const score = putt.result ? this.lagPuttingGameService.calculateHoleScore(putt) : null;
          return html`<li>
            <button
              type="button"
              class="putt-row ${option?.[1] ?? ""}"
              data-putt-target="putt-${index + 1}"
              aria-label="Putt ${index + 1}, ${putt.distance}m, ${option
                ? `${option[2]}, ${option[3]}`
                : "not played"}"
              @click=${() => this.goToPutt(index)}
            >
              <span>${index + 1}</span>
              <span>${putt.distance}m</span>
              <span class="putt-row-result">
                ${option
                  ? html`<span class="led" aria-hidden="true"></span>${option[2]}`
                  : html`<span class="putt-row-empty">–</span>`}
              </span>
              <span
                class="putt-row-score"
                ?data-negative=${score !== null && score < 0}
                ?data-positive=${score !== null && score > 0}
                >${score === null ? "" : this.formatScore(score)}</span
              >
            </button>
          </li>`;
        })}
      </ol>
    </section>`;
  }

  private render() {
    if (!this.currentGame) {
      return;
    }

    const game = this.currentGame;

    render(
      baseLayout({
        submenu: html`
          <a href="/lag-putting">← All rounds</a>
          <span class="base-layout-title">Lag Putting</span>
          <span class="scorecard-breadcrumb-separator" aria-hidden="true">/</span>
          <span class="round-date">${this.formatRoundDate(game.createdAt)}</span>
        `,
        content: html`
        ${this.renderScores(game)}

        ${this.renderNavStrip(game)}

        <div class="putts-container" ${reference(this.puttsContainerRef)}>
          ${game.putts.map((putt, index) => {
            const holeScore =
              this.lagPuttingGameService.calculateHoleScore(putt);
            return html`
              <div class="putt-card" id="${`putt-${index + 1}`}">
                <div class="putt-header">
                  <div>
                    <span class="putt-number">Putt ${index + 1} / 18</span>
                    <div class="putt-distance">${putt.distance}m</div>
                  </div>
                  ${
                    putt.result
                      ? html`<span
                          class="putt-score"
                          ?data-negative="${holeScore < 0}"
                          ?data-positive="${holeScore > 0}"
                          >${this.formatScore(holeScore)}</span
                        >`
                      : html`<span class="putt-score">-</span>`
                  }
                </div>

                ${this.renderResultPicker(putt, index)}
              </div>
            `;
          })}
        </div>

        ${this.renderPuttTable(game)}
      `,
      }),
      this.shadowRoot!,
    );
    this.updateCommands();
  }
}

MLagPuttingScorecardPage.define();

export default MLagPuttingScorecardPage;
