/** Where Bluesky-hosted accounts sign in; it routes each one to the server it lives on. */
export const BLUESKY_SERVICE = 'https://bsky.social'

/**
 * Reads the `SKYDECK_SERVICE` build setting: the server a copy of skydeck signs in to.
 *
 * The page's security policy is fixed when it is built and cannot be widened
 * afterwards, so an account on a self-hosted server needs a build that names that
 * server. Empty means Bluesky. Returns the server's origin, e.g. `https://pds.example.com`.
 */
export function parseService(value: string | undefined): string {
  const raw = value?.trim()
  if (!raw) return BLUESKY_SERVICE
  let url: URL
  try {
    url = new URL(raw.includes('://') ? raw : `https://${raw}`)
  } catch {
    throw new Error(`SKYDECK_SERVICE is not a valid address: ${raw}`)
  }
  if (url.protocol !== 'https:') throw new Error(`SKYDECK_SERVICE must use https: ${raw}`)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`SKYDECK_SERVICE must be just the server's address, like https://pds.example.com: ${raw}`)
  }
  return url.origin
}

/** The server's name as people would write it, for the sign-in dialog. */
export function serviceHost(service: string): string {
  return new URL(service).host
}
