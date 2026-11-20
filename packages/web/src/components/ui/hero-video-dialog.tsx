"use client";

import { Play, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

interface HeroVideoDialogProps {
  videoSrc: string;
  thumbnailSrc: string;
  thumbnailAlt?: string;
  className?: string;
}

export function HeroVideoDialog({
  videoSrc,
  thumbnailSrc,
  thumbnailAlt = "Video thumbnail",
  className,
}: HeroVideoDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setVisible(false);
      return;
    }
    const id = requestAnimationFrame(() => setVisible(true));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  return (
    <div className={cn("relative", className)}>
      <button
        type="button"
        aria-label="Play video"
        className="group relative w-full cursor-pointer border-0 bg-transparent p-0"
        onClick={() => setIsOpen(true)}
      >
        <Image
          src={thumbnailSrc}
          alt={thumbnailAlt}
          width={1920}
          height={1080}
          className="w-full rounded-md border border-fd-border shadow-lg transition-all duration-200 ease-out group-hover:brightness-[0.8]"
        />
        <div className="absolute inset-0 flex scale-[0.9] items-center justify-center transition-all duration-200 ease-out group-hover:scale-100">
          <div className="flex size-24 items-center justify-center rounded-full bg-fd-primary/10 backdrop-blur-md sm:size-28">
            <div className="relative flex size-16 items-center justify-center rounded-full bg-gradient-to-b from-fd-primary/30 to-fd-primary shadow-md transition-all duration-200 ease-out group-hover:scale-[1.15] sm:size-20">
              <Play
                className="size-7 fill-white text-white sm:size-8"
                style={{
                  filter:
                    "drop-shadow(0 4px 3px rgb(0 0 0 / 0.07)) drop-shadow(0 2px 2px rgb(0 0 0 / 0.06))",
                }}
              />
            </div>
          </div>
        </div>
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Video player"
          className={cn(
            "fixed inset-0 z-50 flex items-center justify-center transition-opacity duration-200",
            visible ? "opacity-100" : "opacity-0",
          )}
        >
          <button
            type="button"
            aria-label="Close video"
            onClick={() => setIsOpen(false)}
            className="absolute inset-0 cursor-default bg-black/60 backdrop-blur-md"
          />
          <div
            className={cn(
              "relative mx-4 aspect-video w-full max-w-4xl transition-all duration-200 ease-out md:mx-0",
              visible ? "scale-100 opacity-100" : "scale-95 opacity-0",
            )}
          >
            <button
              type="button"
              aria-label="Close video"
              onClick={() => setIsOpen(false)}
              className="absolute -top-12 right-0 rounded-full bg-neutral-900/60 p-2 text-white ring-1 ring-white/20 backdrop-blur-md"
            >
              <X className="size-5" />
            </button>
            <div className="relative size-full overflow-hidden rounded-2xl border-2 border-white">
              <iframe
                src={videoSrc}
                title="Video player"
                className="size-full rounded-2xl"
                allowFullScreen
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
