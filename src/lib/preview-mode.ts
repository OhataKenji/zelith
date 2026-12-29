/** Whether the current page is the browser-only fixture preview. */
export function isBrowserPreview(
  searchParams: Pick<URLSearchParams, "has">,
  env: { DEV: boolean; MODE: string },
  tauri: boolean,
): boolean {
  const requested = env.MODE === "preview" || (env.DEV && searchParams.has("preview"));
  return requested && !tauri;
}
