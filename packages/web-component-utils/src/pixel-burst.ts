/** Small, viewport-anchored completion reward. A saved rect survives a row rerender. */
export function pixelBurst(origin: Element | DOMRect, sparks = 12, reach = 48): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { return; }
  const { left, top, width, height } = origin instanceof Element
    ? origin.getBoundingClientRect() : origin;
  const colors = ["--color-constructive-fill-loud", "--color-primary-fill-loud", "--color-text"];
  for (let index = 0; index < sparks; index++) {
    const spark = document.createElement("span");
    spark.dataset["pixelBurst"] = "";
    spark.setAttribute("aria-hidden", "true");
    Object.assign(spark.style, { position: "fixed", zIndex: "20", width: "10px", height: "10px",
      pointerEvents: "none", background: `var(${colors[index % colors.length]})`,
      left: `${left + width / 2}px`, top: `${top + height / 2}px` });
    document.body.append(spark);
    const angle = (index / sparks) * Math.PI * 2 + Math.random() * 0.6;
    const distance = reach * (0.6 + Math.random() * 0.4);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    spark.animate([
      { transform: "translate(-50%, -50%) scale(1.2)", opacity: 1 },
      { transform: `translate(calc(${x * 0.85}px - 50%), calc(${y * 0.85}px - 50%)) scale(1)`,
        opacity: 1, offset: 0.6 },
      { transform: `translate(calc(${x}px - 50%), calc(${y}px - 50%)) scale(0)`, opacity: 0 },
    ], { duration: 550 + Math.random() * 250, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" })
      .finished.then(() => spark.remove(), () => spark.remove());
  }
}
