import firaLatin from "@fontsource-variable/fira-code/files/fira-code-latin-wght-normal.woff2?url";
import schibstedLatin from "@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2?url";

if (import.meta.env.DEV) {
  const urls = [schibstedLatin, firaLatin] as const;
  for (const href of urls) {
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "font";
    link.type = "font/woff2";
    link.href = href;
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
  }
}
