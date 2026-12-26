import { useEffect, useRef, useState } from 'react'
import type { BlobRef } from '@atproto/api'
import { readVideo, uploadVideo, videoErrorText, videoProblem, type VideoAgent, type VideoInfo, type VideoProgress } from '../lib/video'

export interface VideoDraft extends VideoInfo {
  file: File
  /** An object URL for the preview. */
  url: string
  alt: string
  progress?: VideoProgress
  /** Set once Bluesky has the video ready to post. */
  blob?: BlobRef
  error?: string
}

/**
 * The video being attached to a post. It starts uploading as soon as it is picked, so Bluesky can
 * process it while the post is being written, and is given up if it is removed or the composer closes.
 */
export function useVideoDraft(agent: VideoAgent) {
  const [video, setVideo] = useState<VideoDraft | null>(null)
  const current = useRef<{ url: string; upload: AbortController } | null>(null)

  const drop = () => {
    current.current?.upload.abort()
    if (current.current) URL.revokeObjectURL(current.current.url)
    current.current = null
  }
  useEffect(() => drop, [])

  const start = async (file: File, url: string, alt: string) => {
    const upload = new AbortController()
    current.current = { url, upload }
    const { signal } = upload
    // Anything that arrives after the video was removed or replaced is ignored.
    const update = (change: Partial<VideoDraft>) => !signal.aborted && setVideo((v) => v && { ...v, ...change })
    setVideo({ file, url, alt })
    try {
      const info = await readVideo(url)
      if (signal.aborted) return
      update(info)
      const problem = videoProblem(file, info)
      if (problem) return update({ error: problem })
      const blob = await uploadVideo(agent, file, { info, signal, onProgress: (progress) => update({ progress }) })
      update({ blob })
    } catch (e) {
      update({ error: videoErrorText(e) })
    }
  }

  // A finished video is saved to one account's server, where a post from another cannot use it,
  // so switching account in the composer sends it again.
  const uploadsAs = useRef(agent)
  useEffect(() => {
    if (uploadsAs.current === agent) return
    uploadsAs.current = agent
    if (!video) return
    current.current?.upload.abort()
    void start(video.file, video.url, video.alt)
  }, [agent])

  return {
    video,
    add: (file: File) => {
      drop()
      void start(file, URL.createObjectURL(file), '')
    },
    retry: () => video && void start(video.file, video.url, video.alt),
    remove: () => {
      drop()
      setVideo(null)
    },
    setAlt: (alt: string) => setVideo((v) => v && { ...v, alt }),
  }
}

function statusText({ blob, progress }: VideoDraft): string {
  if (blob) return 'Ready to post'
  if (!progress) return 'Checking the video…'
  const percent = progress.done === undefined ? '' : ` ${Math.floor(progress.done * 100)}%`
  return progress.stage === 'uploading' ? `Uploading…${percent}` : `${progress.step ?? 'Bluesky is processing the video…'}${percent}`
}

interface Props {
  video: VideoDraft
  maxAlt: number
  disabled: boolean
  onAlt(alt: string): void
  onRemove(): void
  onRetry(): void
}

export function VideoAttachment({ video, maxAlt, disabled, onAlt, onRemove, onRetry }: Props) {
  return (
    <div className="attachment video-draft">
      <div className="thumb">
        <video src={video.url} controls muted playsInline preload="metadata" aria-label="Preview of your video" />
        <button type="button" title="Remove video" onClick={onRemove} disabled={disabled}>
          ×
        </button>
      </div>
      {video.error ? (
        <p className="error small" role="alert">
          {video.error}{' '}
          {!videoProblem(video.file, video) && (
            <button type="button" className="link" onClick={onRetry} disabled={disabled}>
              Try again
            </button>
          )}
        </p>
      ) : (
        <div className="video-status muted small">
          <span>{statusText(video)}</span>
          {!video.blob && <progress value={video.progress?.done} aria-label="Video progress" />}
        </div>
      )}
      <textarea
        rows={2}
        value={video.alt}
        onChange={(e) => onAlt(e.target.value)}
        placeholder="Alt text"
        aria-label="Alt text"
        maxLength={maxAlt}
        disabled={disabled}
      />
    </div>
  )
}
