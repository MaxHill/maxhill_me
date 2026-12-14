import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { globalStyleSheet } from "../../../styles/global-styles";
import { baseLayout, baseLayoutStyleSheet } from "../../shared/templates/base-layout";
import {
  applicationPage,
  applicationPageStyleSheet,
} from "../../shared/templates/application-page";
import { get_DB } from "../../../db";
import { type Round, type RoundSummary, RoundService, summarizeRound } from "../round-service";
import { formatDate, formatToPar } from "../format";
import { goTo, PageCommands } from "../../shared/page-commands";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * Lists played rounds and starts new ones.
 * Route: /rounds
 *
 * @customElement
 * @tagname m-rounds-listing-page
 */
export class MRoundsListingPage extends MElement {
  static tagName = "m-rounds-listing-page";

  private service!: RoundService;
  private unsubscribe: (() => void) | undefined;
  private rounds: Array<{ round: Round; summary: RoundSummary }> = [];
  private commands = new PageCommands();
  private dialogRef = createRef<HTMLDialogElement>();
  private formRef = createRef<HTMLFormElement>();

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
    this.service = new RoundService(await get_DB());
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.service.subscribe(() => void this.reload());
    await this.reload();
  }

  disconnectedCallback() {
    this.commands.clear();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private async reload() {
    const rounds = await this.service.listRoundsNewestFirst();
    this.rounds = await Promise.all(
      rounds.map(async (round) => ({
        round,
        summary: summarizeRound(await this.service.listHoles(round._key)),
      })),
    );
    if (this.isConnected) {
      this.render();
      this.commands.set([
        {
          id: "new-round",
          label: "New round",
          group: "Rounds",
          keywords: "start create",
          run: this.openDialog,
        },
        ...this.rounds.map(({ round }) => ({
          id: `open-${round._key}`,
          label: `Open ${formatDate(round.startedAt)} · ${round.courseName || "Unnamed course"}`,
          group: "Rounds",
          keywords: "round scorecard",
          run: () => goTo(`/rounds/${round._key}`),
        })),
      ]);
    }
  }

  private openDialog = () => {
    this.formRef.value?.reset();
    this.dialogRef.value?.showModal();
  };

  private closeDialog = () => {
    this.dialogRef.value?.close();
  };

  private handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const data = new FormData(this.formRef.value!);
    const round = await this.service.createRound(data.get("courseName")?.toString().trim() ?? "");
    this.closeDialog();
    window.history.pushState({}, "", `/rounds/${round._key}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  private renderRow({ round, summary }: { round: Round; summary: RoundSummary }) {
    return html`
      <a class="round-row" href="/rounds/${round._key}">
        <span class="round-meta">
          <span class="round-date">${formatDate(round.startedAt)}</span>
          <span class="round-course">${round.courseName || "Unnamed course"}</span>
        </span>
        <span class="round-stat">
          <span class="round-stat-label">Holes</span>
          <span class="round-stat-value">${summary.holesPlayed}</span>
        </span>
        <span class="round-stat">
          <span class="round-stat-label">Tiger 5</span>
          <span class="round-stat-value">${summary.tigerFive}</span>
        </span>
        <span
          class="round-score"
          ?data-negative=${summary.toPar < 0}
          ?data-positive=${summary.toPar > 0}
          >${summary.holesPlayed ? formatToPar(summary.toPar) : "–"}</span
        >
      </a>
    `;
  }

  private render() {
    render(
      baseLayout({
        content: applicationPage({
          title: "Rounds",
          content: html`
            <div class="actions-bar">
              <button type="button" class="button" @click=${this.openDialog}>New round</button>
            </div>

            <dialog ${reference(this.dialogRef)} class="new-round-dialog">
              <form
                ${reference(this.formRef)}
                class="stack"
                data-gap="4"
                @submit=${this.handleSubmit}
              >
                <h2>Start a round</h2>
                <m-input name="courseName" label="Course name" placeholder="Optional"></m-input>
                <div class="stack" data-direction="row" data-justify="content-between">
                  <button class="button">Start round</button>
                  <button
                    type="button"
                    class="quiet-button"
                    @click=${this.closeDialog}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </dialog>

            ${this.rounds.length
              ? html`<div class="round-list">
                  <div class="round-list-head" aria-hidden="true">
                    <span>Date</span><span>Course</span><span>Holes</span><span>Tiger 5</span
                    ><span>To par</span>
                  </div>
                  ${this.rounds.map((entry) => this.renderRow(entry))}
                </div>`
              : html`
                  <m-empty-state
                    title="$ rounds --list"
                    message=${"No rounds yet. Start one and log par, score, " +
                      "and Tiger Five mistakes hole by hole."}
                  >
                    <button slot="action" type="button" class="button" @click=${this.openDialog}>
                      New round
                    </button>
                  </m-empty-state>
                `}
          `,
        }),
      }),
      this.shadowRoot!,
    );
  }
}

export default MRoundsListingPage;
