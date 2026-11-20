import { ImageResponse } from "next/og";
import { fonts, generate, logoSrc } from "@/app/[lang]/og/docs/[...slug]/generate";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";

export async function renderHomeOgImage(locale: Locale) {
  const [src, resolvedFonts] = await Promise.all([logoSrc, fonts]);

  // biome-ignore lint/performance/noImgElement: next/og ImageResponse renders plain JSX, not next/image
  const icon = <img src={src} width={48} height={48} alt="" style={{ marginTop: 6 }} />;

  return new ImageResponse(
    generate({ title: "Miravo", description: homeCopy[locale].metaDescription, section: "", icon }),
    { width: 1200, height: 630, fonts: resolvedFonts },
  );
}
