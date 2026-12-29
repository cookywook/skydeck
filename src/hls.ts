import { useEffect, useState, type RefObject } from 'react'

/**
 * Plays one of Bluesky's videos, which it serves as HLS, in a <video>. Loads nothing while `playlist` is undefined.
 * Returns what went wrong, if anything did.
 *
 * hls.js (fetched only the first time a video plays) handles it wherever MediaSource exists. Chrome claims
 * native HLS support but did not load these streams in testing, so the browser's own player is only the fallback.
 */
export function useHls(ref: RefObject<HTMLVideoElement | null>, playlist: string | undefined): string {
  const [error, setError] = useState('')
  useEffect(() => {
    const video = ref.current
    if (!video || !playlist) return
    let stopped = false
    let destroy = () => {}
    import('hls.js')
      .then(({ default: Hls }) => {
        if (stopped) return
        if (!Hls.isSupported()) {
          if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = playlist
          else setError('This browser cannot play Bluesky videos.')
          return
        }
        // hls.js keeps every second already played unless told otherwise; 30s either side is plenty.
        const hls = new Hls({ enableWorker: false, backBufferLength: 30, maxBufferLength: 30 })
        hls.on(Hls.Events.ERROR, (_e, data) => data.fatal && setError('The video could not be loaded.'))
        hls.loadSource(playlist)
        hls.attachMedia(video)
        destroy = () => hls.destroy()
      })
      .catch(() => setError('The video player could not be loaded.'))
    return () => {
      stopped = true
      destroy()
    }
  }, [ref, playlist])
  return error
}
