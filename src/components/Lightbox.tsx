import { useEffect, useRef, useState } from 'react'
import { useHls } from '../hls'
import { useEscape } from './Dialogs'

export type MediaView =
  | { kind: 'images'; images: { fullsize: string; thumb: string; alt: string }[]; index: number }
  | { kind: 'video'; playlist: string; thumbnail?: string; alt?: string }

/** Full-window preview of a post's images or video, over the whole deck. */
export function Lightbox({ media, onClose }: { media: MediaView; onClose(): void }) {
  useEscape(onClose)
  return (
    <div className="lightbox" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <button type="button" className="lightbox-close" title="Close (Esc)" onClick={onClose}>
        ×
      </button>
      {media.kind === 'images' ? <Images media={media} /> : <Video media={media} />}
    </div>
  )
}

function Images({ media }: { media: Extract<MediaView, { kind: 'images' }> }) {
  const [index, setIndex] = useState(media.index)
  const count = media.images.length
  const image = media.images[index]
  const step = (d: number) => setIndex((i) => (i + d + count) % count)

  useEffect(() => {
    if (count < 2) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') step(-1)
      if (e.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `step` only uses the state setter and `count`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count])

  return (
    <>
      {count > 1 && (
        <button type="button" className="lightbox-nav prev" title="Previous (←)" onClick={() => step(-1)}>
          ‹
        </button>
      )}
      <figure>
        {/* The thumbnail shows at once while the full-size image loads over it. */}
        <img key={image.fullsize} src={image.fullsize} alt={image.alt} style={{ backgroundImage: `url("${image.thumb}")` }} />
        {(image.alt || count > 1) && (
          <figcaption>
            {count > 1 && <span className="muted">{`${index + 1} / ${count}`}</span>}
            {image.alt && <span>{image.alt}</span>}
          </figcaption>
        )}
      </figure>
      {count > 1 && (
        <button type="button" className="lightbox-nav next" title="Next (→)" onClick={() => step(1)}>
          ›
        </button>
      )}
    </>
  )
}

function Video({ media }: { media: Extract<MediaView, { kind: 'video' }> }) {
  const ref = useRef<HTMLVideoElement>(null)
  const error = useHls(ref, media.playlist)

  return (
    <figure className="video-figure">
      <video
        ref={ref}
        poster={media.thumbnail}
        aria-label={media.alt}
        controls
        autoPlay
        playsInline
      />
      {(error || media.alt) && <figcaption>{error ? <span className="error">{error}</span> : media.alt}</figcaption>}
    </figure>
  )
}
