export interface Gif {
  /** The GIF as short silent videos, best first. */
  sources: { src: string; type: string }[]
  /** Width over height. */
  ratio: number
  alt: string
}

/**
 * Bluesky's GIF picker posts a link card to a GIF on Klipy (or, in older posts, Tenor), with its size in the
 * address. This recognises those and says where to play them, as Bluesky does: through its own copies, so
 * the GIF site never learns who is watching, and as video, which is a fraction of the size of the GIF.
 * Anything else is an ordinary link.
 */
export function pickedGif(ext: { uri: string; title: string; description: string }): Gif | undefined {
  let url: URL
  try {
    url = new URL(ext.uri)
  } catch {
    return undefined
  }
  const width = Number(url.searchParams.get('ww'))
  const height = Number(url.searchParams.get('hh'))
  if (url.protocol !== 'https:' || !(width > 0 && height > 0) || !Number.isFinite(width / height)) return undefined
  const sources = url.hostname === 'static.klipy.com' ? klipy(url) : url.hostname === 'media.tenor.com' ? tenor(url) : []
  if (!sources.length) return undefined
  return { sources, ratio: width / height, alt: ext.description.replace(/^alt:\s*/i, '').trim() || ext.title }
}

/** /ii/…/name.gif, with the names of the video versions in the query. */
function klipy(url: URL): Gif['sources'] {
  const folder = /^(\/ii\/(?:[\w-]+\/)+)[\w-]+\.gif$/.exec(url.pathname)?.[1]
  if (!folder) return []
  return (['webm', 'mp4'] as const).flatMap((kind) => {
    const name = url.searchParams.get(kind)
    return name && /^[\w-]+$/.test(name) ? [{ src: `https://k.gifs.bsky.app${folder}${name}.${kind}`, type: `video/${kind}` }] : []
  })
}

/** /…AAAAC/name.gif, where the end of the first part says which version of the GIF it is. */
function tenor(url: URL): Gif['sources'] {
  const [, id, name] = /^\/([\w-]+)AAAAC\/([^/]+)\.gif$/.exec(url.pathname) ?? []
  if (!id) return []
  return [
    { src: `https://t.gifs.bsky.app/${id}AAAP3/${name}.webm`, type: 'video/webm' },
    { src: `https://t.gifs.bsky.app/${id}AAAP1/${name}.mp4`, type: 'video/mp4' },
  ]
}
