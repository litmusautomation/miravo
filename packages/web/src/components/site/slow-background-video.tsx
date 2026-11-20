"use client";

/** Runs while the document parses, before React hydrates and before autoplay locks the rate. */
function playbackScript(rate: number): string {
  return `(function(){var s=document.currentScript;var v=s&&s.previousElementSibling;if(!v||v.tagName!=="VIDEO")return;var r=${rate};var apply=function(){v.defaultPlaybackRate=r;if(v.playbackRate!==r)v.playbackRate=r;};apply();v.addEventListener("loadedmetadata",apply);v.addEventListener("play",apply);v.addEventListener("ratechange",function(){if(v.playbackRate!==r)apply();});})();`;
}

function setPlaybackRate(video: HTMLVideoElement, rate: number) {
  if (video.defaultPlaybackRate !== rate) video.defaultPlaybackRate = rate;
  if (video.playbackRate !== rate) video.playbackRate = rate;
}

interface VideoSource {
  readonly media: string;
  readonly src: string;
  readonly type: string;
}

export function SlowBackgroundVideo({
  className,
  playbackRate,
  poster,
  sources,
  tabIndex,
}: {
  className: string;
  playbackRate: number;
  poster: string;
  sources: readonly VideoSource[];
  tabIndex?: number;
}) {
  return (
    <>
      <video
        autoPlay
        className={className}
        loop
        muted
        playsInline
        poster={poster}
        preload="none"
        ref={(node) => {
          if (node) setPlaybackRate(node, playbackRate);
        }}
        tabIndex={tabIndex}
        onLoadedMetadata={(event) => setPlaybackRate(event.currentTarget, playbackRate)}
        onPlay={(event) => setPlaybackRate(event.currentTarget, playbackRate)}
        onRateChange={(event) => setPlaybackRate(event.currentTarget, playbackRate)}
      >
        {sources.map((source) => (
          <source key={source.src} media={source.media} src={source.src} type={source.type} />
        ))}
      </video>
      <script
        // biome-ignore lint/security/noDangerouslySetInnerHtml: rate must be set while the document parses, before autoplay
        dangerouslySetInnerHTML={{ __html: playbackScript(playbackRate) }}
      />
    </>
  );
}
