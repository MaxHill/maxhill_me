import { goTo, PageCommands } from "../../../shared/page-commands";
import { MElement, BindAttribute } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { ClubService } from "../../club-service";
import { get_DB } from "../../../../db";
import { ShotType } from "../../shot-type-service";
import { globalStyleSheet } from "../../../../styles/global-styles";
import { html, render } from "lit-html";
import { sortClubs } from "./club-order";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

interface Club {
  _key: string;
  name: string;
  clubType: string;
  shotTypes?: ShotType[];
}

/**
 * Display a list of all clubs in the bag
 *
 * @customElement
 * @tagname m-club-list
 *
 * @attr {boolean} interactive - Whether cards are clickable (default: true)
 * @attr {string} selected-club-key - Key of the currently selected/editing club
 */
export class MClubList extends MElement {
  static tagName = "m-club-list";

  @BindAttribute()
  interactive: boolean = true;

  @BindAttribute({ attribute: "selected-club-key" })
  selectedClubKey: string = "";

  private clubService!: ClubService;
  private clubs: Club[] = [];
  private commands = new PageCommands();
  private unsubscribe!: () => void;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [globalStyleSheet, baseStyleSheet];
  }

  async connectedCallback() {
    const db = await get_DB();
    this.clubService = new ClubService(db);
    this.unsubscribe = this.clubService.subscribe(
      async () => {
        await this.loadAndRender();
      },
    );
    await this.loadAndRender();
  }

  attributeChangedCallback(
    name: string,
    oldValue: unknown,
    newValue: unknown,
  ): void {
    super.attributeChangedCallback(name, oldValue, newValue);
    // Re-render when the selection changes so `aria-current` on the
    // matching row stays in sync. Skipped pre-connection to avoid
    // rendering before data has loaded.
    if (this.isConnected && this.clubs.length > 0) {
      this.render();
    }
  }

  async disconnectedCallback() {
    this.unsubscribe?.();
    this.commands.clear();
  }

  private async loadAndRender() {
    this.clubs = [];
    for await (const club of this.clubService.table.query()) {
      this.clubs.push(club as Club);
    }
    this.clubs = sortClubs(this.clubs);
    this.render();
    if (this.interactive && this.isConnected) {
      this.commands.set([
        { id: "add-club", label: "Add club", group: "Bag", run: () => goTo("/bag/add") },
        ...this.clubs.map((club) => ({
          id: `edit-club-${club._key}`,
          label: `Edit ${club.name}`,
          group: "Bag",
          keywords: "club",
          run: () => goTo(`/bag/edit/${club._key}`),
        })),
      ]);
    }
  }

  private renderClub(club: Club) {
    const selected = club._key === this.selectedClubKey;
    const shotTypes = club.shotTypes?.length
      ? club.shotTypes.map((shotType: ShotType) => shotType.name).join(", ")
      : "No shot types";
    const body = html`
      <span class="name">${club.name}</span>
      <span class="meta"><span class="club-type">${club.clubType}</span> · ${shotTypes}</span>
    `;
    const current = selected ? "true" : "false";
    return html`
      <li>
        ${this.interactive
          ? html`<a class="club-row" href="/bag/edit/${club._key}" aria-current=${current}
              >${body}</a
            >`
          : html`<div class="club-row" aria-current=${current}>${body}</div>`}
      </li>
    `;
  }

  private render() {
    render(
      html`
        <div class="club-list-container">
          <h2 class="section-heading h2 ff-display">Clubs</h2>
          ${
            this.clubs.length > 0
              ? html`
                  <ul class="rows" aria-label="List of clubs in your bag">
                    ${this.clubs.map((club) => this.renderClub(club))}
                  </ul>
                  ${this.interactive
                    ? html`<a class="quiet-button add-club" data-tone="link" href="/bag/add"
                        >+ Add club</a
                      >`
                    : null}
                `
              : html`
                  <m-empty-state
                    title="$ club --list"
                    message=${"No clubs configured. Add clubs to build your bag " +
                    "and assign shot types."}
                  >
                    <a slot="action" href="/bag/add">+ Add Club</a>
                  </m-empty-state>
                `
          }
        </div>
      `,
      this.shadowRoot!,
    );
  }
}

export default MClubList;
