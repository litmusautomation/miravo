import { readFile } from "node:fs/promises";
import type { ReactNode } from "react";

interface GenerateProps {
  title: string;
  description?: string;
  section: string;
  icon: ReactNode;
}

const ACCENT = "#e29b00";

const logoData = readFile("./src/lib/og/miravo-logo.png");
const fontRegular = readFile("./src/lib/og/SchibstedGrotesk-Regular.ttf");
const fontBold = readFile("./src/lib/og/SchibstedGrotesk-Bold.ttf");

export const logoSrc = logoData.then((buf) => `data:image/png;base64,${buf.toString("base64")}`);

export const fonts = Promise.all([
  fontRegular.then((data) => ({
    name: "Schibsted Grotesk",
    data: data.buffer as ArrayBuffer,
    weight: 400 as const,
  })),
  fontBold.then((data) => ({
    name: "Schibsted Grotesk",
    data: data.buffer as ArrayBuffer,
    weight: 700 as const,
  })),
]);

export function generate({ title, description, section, icon }: GenerateProps) {
  const ghost = section.toUpperCase();

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        backgroundColor: "#07090b",
        padding: "64px",
        position: "relative",
        overflow: "hidden",
        fontFamily: "Schibsted Grotesk",
      }}
    >
      {ghost && (
        <div
          style={{
            position: "absolute",
            top: -40,
            right: -20,
            fontSize: 220,
            fontWeight: 700,
            color: "#161b20",
            lineHeight: 1,
            letterSpacing: "-0.04em",
            display: "flex",
          }}
        >
          {ghost}
        </div>
      )}

      {ghost && (
        <p
          style={{
            fontSize: 15,
            fontWeight: 700,
            letterSpacing: "0.12em",
            color: ACCENT,
            margin: "0 0 16px",
            textTransform: "uppercase",
            display: "flex",
          }}
        >
          {ghost}
        </p>
      )}

      <p
        style={{
          fontSize: 80,
          fontWeight: 700,
          color: "#f3f5f7",
          lineHeight: 1.05,
          letterSpacing: "-0.02em",
          margin: "0 0 24px",
          maxWidth: 860,
          display: "flex",
        }}
      >
        {title}
      </p>

      {description && (
        <p
          style={{
            fontSize: 34,
            fontWeight: 400,
            color: "#9a9fa3",
            lineHeight: 1.45,
            margin: 0,
            maxWidth: 740,
            display: "flex",
          }}
        >
          {description}
        </p>
      )}

      <div
        style={{
          display: "flex",
          marginTop: "auto",
          marginBottom: 28,
          height: 1,
          backgroundColor: "#1a1e22",
        }}
      />

      <div
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: 16,
        }}
      >
        {icon}
        <span
          style={{
            fontSize: 34,
            fontWeight: 700,
            color: "#9a9fa3",
            letterSpacing: "-0.01em",
            display: "flex",
          }}
        >
          Miravo
        </span>
      </div>

      <div
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          height: 3,
          backgroundColor: ACCENT,
          display: "flex",
        }}
      />
    </div>
  );
}
