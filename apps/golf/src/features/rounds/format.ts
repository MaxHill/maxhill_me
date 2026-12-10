export function formatDate(iso: string | undefined): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatToPar(toPar: number): string {
  if (toPar === 0) {
    return "E";
  }
  return toPar > 0 ? `+${toPar}` : `${toPar}`;
}

const SCORE_NAMES: Record<number, string> = {
  [-3]: "Albatross",
  [-2]: "Eagle",
  [-1]: "Birdie",
  0: "Par",
  1: "Bogey",
  2: "Double",
  3: "Triple",
};

export function scoreName(score: number, par: number): string {
  if (score === 1) {
    return "Ace";
  }
  return SCORE_NAMES[score - par] ?? `+${score - par}`;
}
