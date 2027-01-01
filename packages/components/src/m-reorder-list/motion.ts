type Style = "crt" | "blink";
type Row = { node: HTMLElement; rect: DOMRect; style: Style; ghost?: HTMLElement };
const running = new WeakMap<Element, () => void>();

function rows(root: Element): Map<string, Row> {
  const result = new Map<string, Row>();
  for (const list of root.querySelectorAll("m-reorder-list[motion]")) {
    const style = list.getAttribute("motion");
    if (style !== "crt" && style !== "blink") { continue; }
    const selector = ":scope > ul > li[data-key], :scope > ol > li[data-key]";
    for (const node of list.querySelectorAll<HTMLElement>(selector)) {
      if (node.getClientRects().length) {
        result.set(node.dataset["key"]!, { node, rect: node.getBoundingClientRect(), style });
      }
    }
  }
  return result;
}

function ghost(row: Row): HTMLElement {
  const clone = row.node.cloneNode(true) as HTMLElement;
  // Preserve scoped app styles after the real row (or its list) leaves the DOM.
  const originals = [row.node, ...row.node.querySelectorAll<HTMLElement>("*")];
  const copies = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  originals.forEach((node, index) => {
    const copy = copies[index]!;
    const style = getComputedStyle(node);
    for (const property of style) {
      copy.style.setProperty(property, style.getPropertyValue(property));
    }
    copy.removeAttribute("id");
    // Exit visuals must not reconnect live controls (for example, popovers).
    if (copy.localName.includes("-")) {
      const visual = document.createElement("span");
      visual.style.cssText = copy.style.cssText;
      visual.append(...copy.childNodes);
      copy.replaceWith(visual);
    }
  });
  clone.inert = true;
  clone.setAttribute("aria-hidden", "true");
  clone.dataset["listExit"] = "";
  Object.assign(clone.style, { position: "fixed", margin: "0", boxSizing: "border-box",
    background: background(row.node),
    left: `${row.rect.left}px`, top: `${row.rect.top}px`, width: `${row.rect.width}px`,
    height: `${row.rect.height}px`, pointerEvents: "none", zIndex: "10" });
  return clone;
}

function background(node: Element): string {
  for (let current: Element | null = node; current; current = current.parentElement) {
    const color = getComputedStyle(current).backgroundColor;
    if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") { return color; }
  }
  return "var(--color-background)";
}

function reveal(node: HTMLElement, style: Style, entering: boolean,
  { animations, cleanup }: { animations: Animation[]; cleanup: (() => void)[] }) {
  if (style === "blink") {
    animations.push(node.animate(entering ? [
      { opacity: 0, offset: 0 }, { opacity: 0, offset: 0.26 },
      { opacity: 1, offset: 0.27 }, { opacity: 1, offset: 0.54 },
      { opacity: 0.2, offset: 0.55 }, { opacity: 0.2, offset: 0.72 },
      { opacity: 1, offset: 0.73 }, { opacity: 1, offset: 1 },
    ] : [
      { opacity: 1, offset: 0 }, { opacity: 1, offset: 0.27 },
      { opacity: 0.2, offset: 0.28 }, { opacity: 0.2, offset: 0.45 },
      { opacity: 1, offset: 0.46 }, { opacity: 1, offset: 0.73 },
      { opacity: 0, offset: 0.74 }, { opacity: 0, offset: 1 },
    ], { duration: entering ? 260 : 200, delay: entering ? 120 : 0, fill: "both" }));
    return;
  }
  const cover = document.createElement("span");
  cover.setAttribute("aria-hidden", "true");
  Object.assign(cover.style, { position: "absolute", inset: "0", pointerEvents: "none",
    background: background(node), borderTop: "1px solid var(--color-primary-fill-loud)",
    transformOrigin: "bottom", zIndex: "1" });
  const position = node.style.position;
  if (getComputedStyle(node).position === "static") { node.style.position = "relative"; }
  node.append(cover);
  cleanup.push(() => { cover.remove(); node.style.position = position; });
  animations.push(cover.animate([
    { transform: `scaleY(${entering ? 1 : 0})` },
    { transform: `scaleY(${entering ? 0 : 1})` },
  ], { duration: entering ? 420 : 260, easing: "steps(12, end)", fill: "both" }));
}

/** Animate explicitly changed keys around a synchronous render. Other renders stay still. */
export function transition(root: Element, update: () => void, keys: readonly string[]): void {
  running.get(root)?.();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  if (!keys.length || reduced.matches || root.querySelector(".reordering")) { update(); return; }
  const changed = new Set(keys);
  const before = rows(root);
  for (const [key, row] of before) {
    if (changed.has(key)) { row.ghost = ghost(row); }
  }
  update();
  const after = rows(root);
  const animations: Animation[] = [];
  const cleanup: (() => void)[] = [];
  let finished = false;
  const finish = () => {
    if (finished) { return; }
    finished = true;
    for (const animation of animations) { animation.cancel(); }
    for (const remove of cleanup) { remove(); }
    reduced.removeEventListener("change", finish);
    window.removeEventListener("scroll", finish, true);
    window.removeEventListener("resize", finish);
    root.removeEventListener("pointerdown", finish, true);
    if (running.get(root) === finish) { running.delete(root); }
  };
  let exiting = false;
  for (const [key, row] of before) {
    if (row.ghost && after.get(key)?.node !== row.node) {
      document.body.append(row.ghost);
      cleanup.push(() => row.ghost!.remove());
      reveal(row.ghost, row.style, false, { animations, cleanup });
      // A finished wipe must not cover neighbors while they close the gap.
      void animations.at(-1)!.finished.then(() => row.ghost!.remove(), () => {});
      exiting = true;
    }
  }
  for (const [key, row] of after) {
    const previous = before.get(key);
    if (changed.has(key) && previous?.node !== row.node) {
      reveal(row.node, row.style, true, { animations, cleanup });
    }
    if (previous?.node === row.node) {
      const offset = previous.rect.top - row.rect.top;
      if (offset) {
        animations.push(row.node.animate([
          { transform: `translateY(${offset}px)` }, { transform: "translateY(0)" },
        ], { duration: 180, delay: exiting ? 260 : 0, easing: "ease-out", fill: "both" }));
      }
    }
  }
  running.set(root, finish);
  reduced.addEventListener("change", finish);
  window.addEventListener("scroll", finish, true);
  window.addEventListener("resize", finish);
  root.addEventListener("pointerdown", finish, true);
  void Promise.all(animations.map((animation) => animation.finished.catch(() => {}))).then(finish);
}
