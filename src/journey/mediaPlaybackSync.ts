export type PlaybackMediaElement = {
  pause: () => void;
  play: () => Promise<unknown> | void;
};

export type RestartablePlaybackMediaElement = Pick<PlaybackMediaElement, "pause"> & {
  currentTime: number;
};

/** Replay starts soundtrack ownership from the beginning, never from completion's pause point. */
export function rewindPlaybackMediaElement(element: RestartablePlaybackMediaElement | null) {
  if (!element) return;
  element.pause();
  element.currentTime = 0;
}

/** Keep chapter video transport subordinate to the Startrips playback state. */
export function syncPlaybackMediaElement(
  element: PlaybackMediaElement | null,
  playing: boolean,
  onPlayFailure?: (error: unknown) => void,
) {
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  if (!element) return cancel;
  if (!playing) {
    element.pause();
    return cancel;
  }

  try {
    const result = element.play();
    if (result && typeof result.then === "function") {
      void result.catch((error) => {
        if (!cancelled) onPlayFailure?.(error);
      });
    }
  } catch (error) {
    if (!cancelled) onPlayFailure?.(error);
  }
  return cancel;
}

// Mobile WebKit may suspend at HAVE_METADATA despite preload=auto. Request
// one decoded frame on the same element and pause it in the same task, before
// any trim seek. The presentation gate still owns the actual start.
export function primePlaybackVideoFrame(video: PlaybackMediaElement & {
  muted: boolean; paused: boolean; readyState: number;
}) {
  if (!video.paused || video.readyState !== 1) return;
  const muted = video.muted;
  try {
    video.muted = true;
    syncPlaybackMediaElement(video, true);
    video.pause();
  } finally {
    video.muted = muted;
  }
}
