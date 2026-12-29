import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useHls } from '../hls'
import type { Gif } from '../lib/gifs'

interface GifPlayerProps {
  /** Video files to play, or none when `playlist` is given. */
  sources?: Gif['sources']
  /** A GIF uploaded to Bluesky, which serves it as it does any video. */
  playlist?: string
  poster?: string
  ratio?: number
  alt?: string
  /** Shown instead if the GIF cannot be played. */
  fallback: ReactNode
}

/**
 * A GIF, playing in the post while it is on screen. A click pauses it, or plays it again.
 * It waits for a click when the person has asked their device for less motion.
 */
export function GifPlayer({ sources, playlist, poster, ratio, alt, fallback }: GifPlayerProps) {
  const ref = useRef<HTMLVideoElement>(null)
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [onScreen, setOnScreen] = useState(false)
  const [failed, setFailed] = useState(false)
  const playing = onScreen && !paused
  // Loaded once wanted and then kept until it scrolls away, so a deck full of GIFs holds only those in view.
  const [wanted, setWanted] = useState(false)
  const error = useHls(ref, wanted ? playlist : undefined)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.2 })
    observer.observe(video)
    return () => observer.disconnect()
  }, [])

  useEffect(() => setWanted((was) => onScreen && (was || !paused)), [onScreen, paused])

  useEffect(() => {
    const video = ref.current
    if (!video) return
    // React sets `muted` too late for some browsers' autoplay rules.
    video.muted = true
    // Refused or interrupted by scrolling away: the picture stays, and coming back tries again.
    if (playing) video.play().catch(() => {})
    else video.pause()
  }, [playing, wanted])

  if (failed || error) return fallback
  return (
    <button
      type="button"
      className="gif"
      title={alt || undefined}
      aria-label={`${paused ? 'Play' : 'Pause'} GIF${alt ? `: ${alt}` : ''}`}
      style={{ '--ratio': ratio ?? 16 / 9 } as CSSProperties}
      onClick={() => setPaused((p) => !p)}
    >
      <video ref={ref} poster={poster} autoPlay={playing} preload="none" loop muted playsInline>
        {sources?.map((s, i) => (
          // The browser tries each in turn, so only the last one failing means there is nothing to play.
          <source key={s.src} src={s.src} type={s.type} onError={i === sources.length - 1 ? () => setFailed(true) : undefined} />
        ))}
      </video>
      {paused && <span className="play">▶</span>}
      <span className="gif-badge">GIF</span>
    </button>
  )
}
