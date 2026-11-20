import type { Metadata } from "next";
import { generateHomeMetadata, HomePageContent } from "@/lib/routes/home-page";
import { LocaleShell } from "@/lib/routes/locale-shell";

export function generateMetadata(): Metadata {
  return generateHomeMetadata("en");
}

export default function HomePage() {
  return (
    <LocaleShell locale="en">
      <HomePageContent locale="en" />
    </LocaleShell>
  );
}
