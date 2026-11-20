import type { Metadata } from "next";
import type { ReactNode } from "react";
import { JsonLd } from "@/components/site/json-ld";
import { WebMCPProvider } from "@/components/site/web-mcp-provider";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site-metadata";
import "./globals.css";

const siteUrl = SITE_URL.toString();

export const metadata: Metadata = {
  applicationName: SITE_NAME,
  metadataBase: SITE_URL,
  title: {
    default: "Miravo | Open-source factory simulator",
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  openGraph: {
    siteName: SITE_NAME,
  },
  twitter: {
    card: "summary_large_image",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const organizationJsonLd = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: siteUrl,
    logo: new URL("/miravo-logo.webp", SITE_URL).toString(),
    sameAs: ["https://github.com/litmusautomation/miravo/releases"],
  } as const;
  const websiteJsonLd = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    url: siteUrl,
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: new URL("/docs?q={search_term_string}", SITE_URL).toString(),
      },
      "query-input": "required name=search_term_string",
    },
  } as const;

  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <JsonLd data={organizationJsonLd} />
        <JsonLd data={websiteJsonLd} />
        {children}
        <WebMCPProvider />
      </body>
    </html>
  );
}
