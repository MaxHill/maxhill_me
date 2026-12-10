import { isMuted, setMuted, wireUp } from "@maxhill/button-sounds";

const MUTED_KEY = "sounds-muted";

function storedMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === "true";
  } catch {
    return false;
  }
}

function syncToggles(): void {
  const muted = isMuted();
  document.querySelectorAll<HTMLButtonElement>(".sound-toggle").forEach((toggle) => {
    toggle.setAttribute("aria-pressed", String(muted));
    toggle.setAttribute("aria-label", muted ? "Unmute sounds" : "Mute sounds");
    toggle.title = muted ? "Unmute sounds" : "Mute sounds";
  });
}

/** Give every `[data-button-sound]` element a click sound, once per element. */
function wireSounds(): void {
  document.querySelectorAll<HTMLElement>("[data-button-sound]").forEach((element) => {
    if (element.dataset.buttonSoundWired !== undefined) {
      return;
    }
    element.dataset.buttonSoundWired = "";
    wireUp(element, "hi75-soft", { volume: 0.3, pitchVariation: 0.05 });
  });
}

setMuted(storedMuted());

document.addEventListener("click", (event) => {
  const toggle = (event.target as Element | null)?.closest(".sound-toggle");
  if (!toggle) {
    return;
  }
  setMuted(!isMuted());
  try {
    localStorage.setItem(MUTED_KEY, String(isMuted()));
  } catch {
    // Keep the in-memory setting when storage is unavailable.
  }
  syncToggles();
});

window.addEventListener("storage", (event) => {
  if (event.key === MUTED_KEY || event.key === null) {
    setMuted(storedMuted());
    syncToggles();
  }
});

document.addEventListener("astro:page-load", () => {
  syncToggles();
  wireSounds();
});
