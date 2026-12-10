// Resolves the URL a sound’s audio file is loaded from.
//
// Vendored change: upstream loads files from the jsDelivr CDN. Here the MP3s
// live in this package and the consuming Vite build emits them, so sounds are
// served from the app's own origin. Only files that are requested are downloaded.
//
// Consumers who want a different host can still pass their own baseUrl, or call setPath().

const BUNDLED_URLS: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>('../../assets/*.mp3', {
      query: '?url',
      import: 'default',
      eager: true,
    }),
  ).map(([path, url]) => [path.replace(/^.*\/(.+)\.mp3$/, '$1'), url]),
);

// Build the URL for a sound’s .mp3 file. `name` is the sound name (e.g. 'uhk-soft'). Without `baseUrl`, the bundled copy is used; pass your own to self-host elsewhere — for example '/sounds/'.
export function resolveSoundUrl(name: string, baseUrl?: string): string {
  if (baseUrl === undefined) {
    const bundled = BUNDLED_URLS[name];
    if (bundled) return bundled;
    throw new Error(`[button-sounds] No bundled audio file for "${name}"`);
  }
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${base}${name}.mp3`;
}
