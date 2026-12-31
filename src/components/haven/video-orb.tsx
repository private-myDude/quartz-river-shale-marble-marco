import { useEffect, useState } from "react";
import { Mic, Plus, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { decryptPoster } from "@/lib/haven/vault";
import type { StoredVideo } from "@/lib/haven/types";

export function VideoOrb({
  name,
  subtitle,
  video,
  unread,
  self,
  group,
  onClick,
}: {
  name: string;
  subtitle?: string;
  video?: StoredVideo;
  unread?: number;
  self?: boolean;
  group?: boolean;
  onClick: () => void;
}) {
  // Home shows each person's latest clip as a still frame. Decrypting and
  // looping every full clip at once could run an iPhone out of memory, and
  // would quietly preview unwatched and view-once clips.
  const [poster, setPoster] = useState<string | null>(null);
  const isAudio = video?.kind === "audio";

  useEffect(() => {
    let posterUrl: string | null = null;
    let cancelled = false;
    if (!video || isAudio) {
      setPoster(null);
      return;
    }
    void decryptPoster(video.id)
      .then((still) => {
        if (cancelled || !still) return;
        posterUrl = URL.createObjectURL(still);
        setPoster(posterUrl);
      })
      .catch(() => {
        if (!cancelled) setPoster(null);
      });
    return () => {
      cancelled = true;
      if (posterUrl) URL.revokeObjectURL(posterUrl);
    };
  }, [video?.id, isAudio]);

  const initial = name.slice(0, 1).toUpperCase();

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col items-center gap-2.5 text-center"
    >
      <span className="relative size-36 sm:size-40">
        <span
          className={cn(
            "absolute inset-0 overflow-hidden rounded-full orb-ring bg-ink-2",
            "transition-transform duration-200 group-active:scale-[0.96]",
          )}
        >
          {poster && !isAudio ? (
            <img src={poster} alt="" className="size-full object-cover" />
          ) : (
            <span className="flex size-full items-center justify-center spec text-3xl font-medium text-mist">
              {self ? (
                <Plus className="size-10 text-fog/80" />
              ) : isAudio ? (
                <Mic className="size-10 text-fog/80" />
              ) : group ? (
                <Users className="size-10 text-fog/80" />
              ) : (
                initial
              )}
            </span>
          )}
        </span>
        {unread ? (
          <span className="absolute right-1 top-2 grid min-w-6 place-items-center rounded-full bg-fog px-1.5 py-0.5 text-[11px] font-semibold text-accent-fg tabular-nums">
            {unread}
          </span>
        ) : null}
      </span>
      <span className="text-sm font-medium text-fog">{name}</span>
      {subtitle ? <span className="text-xs text-mute">{subtitle}</span> : null}
    </button>
  );
}
