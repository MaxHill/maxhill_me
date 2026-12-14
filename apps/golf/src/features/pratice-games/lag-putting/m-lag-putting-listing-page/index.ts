import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { asyncAppend } from "lit-html/directives/async-append.js";
import { globalStyleSheet } from "../../../../styles/global-styles";
import {
  baseLayout,
  baseLayoutStyleSheet,
} from "../../../shared/templates/base-layout";
import {
  applicationPage,
  applicationPageStyleSheet,
} from "../../../shared/templates/application-page";
import { get_DB } from "../../../../db.ts";
import {
  LagPuttingGame,
  LagPuttingGameService,
} from "../lag-putting-service.ts";
import { CreateLagPuttingSubmitEventEvent } from "../m-create-lag-putting-game-form/events";
import { renderDangerZone } from "../../../shared/templates/danger-zone";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

import { goTo, PageCommands } from "../../../shared/page-commands";
import { formatDate } from "../../../rounds/format";
/**
 * Listing page for the lag putting game
 *
 * @customElement
 * @tagname m-lag-putting-listing-page
 */
export class MLagPuttingListingPage extends MElement {
  static tagName = "m-lag-putting-listing-page";

  private createDialogRef = createRef<HTMLDialogElement>();
  private editDialogRef = createRef<HTMLDialogElement>();

  lagPuttingGameService!: LagPuttingGameService;
  private unsubscribe: (() => void) | undefined;
  private hasGames = false;
  private selectedGame: LagPuttingGame | null = null;
  private commands = new PageCommands();

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [
      globalStyleSheet,
      baseLayoutStyleSheet,
      applicationPageStyleSheet,
      baseStyleSheet,
    ];
  }

  async connectedCallback() {
    const db = await get_DB();
    this.lagPuttingGameService = new LagPuttingGameService(db);
    await this.refreshHasGames();
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.lagPuttingGameService.subscribe(
      () => {
        this.handleGamesChanged();
      },
    );
    this.render();
  }

  private handleGamesChanged = async () => {
    await this.refreshHasGames();
    this.render();
  };

  private async refreshHasGames() {
    const games = await this.lagPuttingGameService.listGames();
    this.hasGames = games.length > 0;
    if (!this.isConnected) {
      return;
    }
    const group = "Lag putting";
    this.commands.set([
      {
        id: "new-game",
        label: "New lag putting game",
        group,
        keywords: "start create",
        run: this.handleOpenCreateDialog,
      },
      ...games.flatMap((game) => {
        const name = `${formatDate(game.createdAt)} · ${game.courseName || "Unnamed course"}`;
        return [
          {
            id: `open-${game._key}`,
            label: `Open ${name}`,
            group,
            keywords: "scorecard",
            run: () => goTo(`/lag-putting/${game._key}`),
          },
          {
            id: `edit-${game._key}`,
            label: `Edit ${name}`,
            group,
            keywords: "change settings",
            run: () => this.handleOpenEditDialog(game),
          },
        ];
      }),
    ]);
  }

  disconnectedCallback() {
    this.commands.clear();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private handleOpenCreateDialog = () => {
    this.createDialogRef.value?.showModal();
  };

  private handleCloseCreateDialog = () => {
    this.createDialogRef.value?.close();
  };

  private handleCreateSubmit = async (e: CreateLagPuttingSubmitEventEvent) => {
    await this.lagPuttingGameService.createGame(e.detail.value);
    this.handleCloseCreateDialog();
  };

  private handleOpenEditDialog = (game: LagPuttingGame) => {
    this.selectedGame = game;
    this.render();
    this.editDialogRef.value?.showModal();
  };

  private handleCloseEditDialog = () => {
    this.editDialogRef.value?.close();
    this.selectedGame = null;
    this.render();
  };

  private handleEditSubmit = async (e: CreateLagPuttingSubmitEventEvent) => {
    if (!this.selectedGame) {
      return;
    }

    const updatedGame: LagPuttingGame = {
      ...this.selectedGame,
      courseName: e.detail.value.courseName,
      practiceAreaName: e.detail.value.practiceAreaName,
    };

    await this.lagPuttingGameService.updateGame(updatedGame);
    this.handleCloseEditDialog();
  };

  private handleDeleteSelectedGame = async () => {
    if (!this.selectedGame) {
      return;
    }

    const shouldDelete = confirm(
      `Delete round from ${this.formatDate(this.selectedGame.createdAt)}?`,
    );
    if (!shouldDelete) {
      return;
    }

    await this.lagPuttingGameService.deleteGame(this.selectedGame._key);
    this.handleCloseEditDialog();
  };

  private formatDate(createdAt: string | undefined): string {
    if (!createdAt) {
      return "—";
    }
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) {
      return "—";
    }
    return date.toLocaleDateString("en-US", {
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

  private renderEditDialog() {
    return html`<dialog
      ${reference(this.editDialogRef)}
      class="edit-game-dialog"
    >
      ${
        this.selectedGame
          ? html`
              <m-create-lag-putting-game-form
                mode="edit"
                course-name="${this.selectedGame.courseName}"
                practice-area-name="${this.selectedGame.practiceAreaName}"
                @create-lag-putt-cancel="${this.handleCloseEditDialog}"
                @create-lag-putting-submit-event="${this.handleEditSubmit}"
              ></m-create-lag-putting-game-form>

              ${renderDangerZone({
                attributes: [["data-margin", "bs-4"]],
                title: "Danger zone",
                actionLabel: "Delete game",
                onAction: this.handleDeleteSelectedGame,
              })}
            `
          : null
      }
    </dialog>`;
  }

  private renderCreateDialog() {
    return html`<dialog
      ${reference(this.createDialogRef)}
      class="new-game-dialog"
    >
      <m-create-lag-putting-game-form
        @create-lag-putt-cancel="${this.handleCloseCreateDialog}"
        @create-lag-putting-submit-event="${this.handleCreateSubmit}"
      ></m-create-lag-putting-game-form>
    </dialog>`;
  }

  private renderGameRow(game: LagPuttingGame) {
                    const totalScore =
                      this.lagPuttingGameService.calculateTotalScore(
                        game.putts,
                      );
                    const completed = game.putts.filter(
                      (p) => p.result !== null,
                    ).length;
                    const isComplete = completed === 18;

                    return html`
                      <div class="game-row">
                        <a
                          class="game-row-link"
                          href="${"/lag-putting/" + game._key}"
                        >
                          <div class="game-meta">
                            <span class="game-date"
                              >${this.formatDate(game.createdAt)}</span
                            >
                            <span class="game-details">${game.courseName}</span>
                          </div>
                          <span
                            class="game-progress"
                            ?data-incomplete="${!isComplete}"
                            >${completed}/18</span
                          >
                          <span
                            class="game-score"
                            ?data-negative="${totalScore < 0}"
                            ?data-positive="${totalScore > 0}"
                            >${this.formatScore(totalScore)}</span
                          >
                        </a>
                        <button
                          type="button"
                          class="quiet-button game-edit-button"
                          @click="${() => this.handleOpenEditDialog(game)}"
                        >
                          Edit
                        </button>
                      </div>
                    `;

  }

  private render() {
    const games = this.lagPuttingGameService.queryGamesNewestFirst();

    render(
      baseLayout({
        content: applicationPage({
          title: "Lag Putting",
          content: html`
            <div class="actions-bar">
              <button
                type="button"
                class="button"
                @click=${this.handleOpenCreateDialog}
              >
                New round
              </button>
              <a href="/lag-putting/regler" class="quiet-button">Rules</a>
            </div>

            ${this.renderCreateDialog()} ${this.renderEditDialog()}
            ${
              this.hasGames
                ? html`
                    <div class="game-list">
                      <div class="game-list-head" aria-hidden="true">
                        <span>Date</span><span>Course</span><span>Putts</span><span>Score</span>
                      </div>
                      ${asyncAppend(games, (game) =>
                        this.renderGameRow(game as LagPuttingGame))}
                    </div>
                  `
                : html`
                    <m-empty-state
                      title="$ lag-putting --list"
                      message=${"No rounds yet. Start your first lag putting round " +
                        "to track progress over time."}
                    >
                      <button
                        slot="action"
                        type="button"
                        class="button"
                        @click=${this.handleOpenCreateDialog}
                      >
                        New round
                      </button>
                    </m-empty-state>
                  `
            }
          `,
        }),
      }),
      this.shadowRoot!,
    );
  }
}

export default MLagPuttingListingPage;
