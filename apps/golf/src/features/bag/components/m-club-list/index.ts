import { goTo, PageCommands } from "../../../shared/page-commands";
import { MElement, BindAttribute } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { ClubService } from "../../club-service";
import { get_DB } from "../../../../db";
import { ShotType } from "../../shot-type-service";
import { globalStyleSheet } from "../../../../styles/global-styles";
import { html, render } from "lit-html";
import "@maxhill/components/m-card";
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
    // Re-render when the selection changes so the `.selected` class on the
    // matching <m-card> stays in sync. Skipped pre-connection to avoid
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

  private renderAddClubCard() {
    return html`                            <m-card
                              href="/bag/add"
                              class="add-club-card"
                              aria-label="Add new club to bag"
                            >
                              <div class="add-club-content">
                                <span class="plus-icon">+</span>
                                <span class="label">Add club</span>
                              </div>
                            </m-card>`;
  }

  private render() {
    render(
      html`
        <div class="club-list-container">
          <h2 class="section-heading h2 ff-display">Clubs</h2>
          ${
            this.clubs.length > 0
              ? html`
                  <div
                    class="clubs"
                    role="list"
                    aria-label="List of clubs in your bag"
                  >
                    ${this.clubs.map(
                      (club) => html`
                        <m-card
                          href=${this.interactive ? `/bag/edit/${club._key}` : undefined}
                          class=${club._key === this.selectedClubKey ? "selected" : ""}
                          role="listitem"
                          aria-label=${`${club.name}, ${club.shotTypes?.length || 0} shot types`}
                          aria-current=${club._key === this.selectedClubKey ? "true" : undefined}
                        >
                          <div class="card-content">
                            <div class="name">${club.name}</div>
                            <div class="club-type">${club.clubType}</div>
                            <div class="shot-types">
                              ${
                                club.shotTypes && club.shotTypes.length > 0
                                  ? club.shotTypes
                                      .map(
                                        (shotType: ShotType) => shotType.name,
                                      )
                                      .join(", ")
                                  : "No shot types"
                              }
                            </div>
                          </div>
                        </m-card>
                      `,
                    )}
                    ${
                      this.interactive
                        ? html`
${this.renderAddClubCard()}
                          `
                        : null
                    }
                  </div>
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
