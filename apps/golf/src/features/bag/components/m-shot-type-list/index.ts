import { MElement, BindAttribute } from "@maxhill/web-component-utils";
import { goTo, PageCommands } from "../../../shared/page-commands";
import styles from "./index.css?inline";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { get_DB } from "../../../../db";
import { ShotType, ShotTypeService } from "../../shot-type-service";
import { globalStyleSheet } from "../../../../styles/global-styles";
import "@maxhill/components/m-card";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * Display a list of all shot types
 *
 * @customElement
 * @tagname m-shot-type-list
 * 
 * @attr {boolean} interactive - Whether items are clickable (default: true)
 */
export class MShotTypeList extends MElement {
  static tagName = "m-shot-type-list";

  @BindAttribute()
  interactive: boolean = true;

  private shot_type_repository!: ShotTypeService;
  private shotTypes: ShotType[] = [];
  private unsubscribe!: () => void;
  private createDialogRef = createRef<HTMLDialogElement>();
  private commands = new PageCommands();

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [globalStyleSheet, baseStyleSheet];
  }

  async connectedCallback() {
    const db = await get_DB();
    this.shot_type_repository = new ShotTypeService(db);

    this.unsubscribe = this.shot_type_repository.subscribe(async () => {
      await this.renderComponent();
    });

    await this.renderComponent();
  }

  async disconnectedCallback() {
    this.unsubscribe?.();
    this.commands.clear();
  }

  private openCreateDialog = () => {
    this.createDialogRef.value?.showModal();
  };

  private closeCreateDialog = () => {
    this.createDialogRef.value?.close();
  };

  private renderCreateDialog() {
    return html`<dialog
      ${reference(this.createDialogRef)}
      class="create-shot-type-dialog"
      aria-label="Create new shot type"
    >
      <m-shot-type-form
        inline
        @shot-type-created=${this.closeCreateDialog}
        @cancel=${this.closeCreateDialog}
      ></m-shot-type-form>
    </dialog>`;
  }

  private updateCommands() {
    if (!this.interactive || !this.isConnected) {
      return;
    }
    this.commands.set([
      { id: "add-shot-type", label: "Add shot type", group: "Bag", run: this.openCreateDialog },
      ...this.shotTypes.map((shotType) => ({
        id: `edit-shot-type-${shotType._key}`,
        label: `Edit ${shotType.name}`,
        group: "Bag",
        keywords: "shot type",
        run: () => goTo(`/bag/shot-type/edit/${shotType._key}`),
      })),
    ]);
  }

  private async renderComponent() {
    this.shotTypes = [];
    for await (const shotType of this.shot_type_repository.table.query()) {
      if (!shotType.archived) {
        this.shotTypes.push(shotType as ShotType);
      }
    }
    
    this.shotTypes.sort((a, b) => a.name.localeCompare(b.name));
    this.updateCommands();

    render(html`
      <div class="shot-type-container">
        <h2 class="section-heading h2 ff-display">Shot Types</h2>
        ${this.shotTypes.length > 0 ? html`
          <div class="shot-types" role="list" aria-label="List of shot types">
            ${this.shotTypes.map(shotType => {
              const key = shotType._key;
              return html`
              <m-card 
                href=${this.interactive ? `/bag/shot-type/edit/${key}` : undefined}
                role="listitem"
                aria-label=${`${shotType.name}, ${shotType.description || "no description"}`}
                class="shot-type-card"
              >
                <div class="shot-type-content">
                  <div class="name">
                    ${shotType.name}
                  </div>
                  ${shotType.description
                    ? html`<div class="description">${shotType.description}</div>`
                    : null}
                </div>
              </m-card>
            `})}
            ${this.interactive ? html`
              <button
                type="button"
                class="button create-shot-type-button"
                data-variant="secondary"
                data-margin="bs-2"
                @click=${this.openCreateDialog}
              >
                + Create New Shot Type
              </button>
            ` : null}
          </div>
        ` : html`
          <m-empty-state
            title="$ shottype --list"
            message=${"No shot types configured. Add shot types to " +
                    "categorize different ways you can hit each club."}
          >
            <button
              slot="action"
              type="button"
              class="button"
              @click=${this.openCreateDialog}
            >
              + Add Shot Type
            </button>
          </m-empty-state>
        `}
        ${this.interactive ? this.renderCreateDialog() : null}
      </div>
    `, this.shadowRoot!);
  }
}
