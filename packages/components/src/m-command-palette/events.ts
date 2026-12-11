import type { MCommand } from "../m-command";

export interface MCommandPaletteRunEventDetail {
  command: MCommand;
}

export class MCommandPaletteRunEvent extends CustomEvent<MCommandPaletteRunEventDetail> {
  constructor(detail: MCommandPaletteRunEventDetail) {
    super("m-command-palette-run", {
      detail,
      bubbles: true,
      composed: true,
    });
  }
}
