import type { ReactNode } from "react";
import { DocsRootProvider } from "@/components/docs/root-provider";
import { DocsLayoutContent } from "@/lib/routes/docs-layout";
import { LocaleShell } from "@/lib/routes/locale-shell";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <LocaleShell locale="en">
      <DocsRootProvider locale="en">
        <DocsLayoutContent locale="en">{children}</DocsLayoutContent>
      </DocsRootProvider>
    </LocaleShell>
  );
}
