"use client";
import { useTheme } from "next-themes";

import { useEffect, useId, useRef, useState } from "react";

export function Mermaid({ chart }: { chart: string }) {
  const id = useId();
  const [svg, setSvg] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const theme = useTheme().resolvedTheme === "light" ? "light" : "dark";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const mermaid = (await import("mermaid")).default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "loose",
        theme: theme === "dark" ? "dark" : "default",
        themeCSS: "margin: 1.5rem auto 0;",
      });
      try {
        const { svg } = await mermaid.render(
          id.replaceAll(":", ""),
          chart,
          ref.current ?? undefined,
        );
        if (!cancelled) setSvg(svg);
      } catch (err) {
        console.error("Mermaid render error:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chart, id, theme]);

  return (
    <div
      className="my-6 flex justify-center overflow-x-auto rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] bg-[color:color-mix(in_o_k_l_a_b,var(--color-fd-card)_76%,transparent)] p-4"
      ref={ref}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid-generated SVG from author MDX, not user input
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
