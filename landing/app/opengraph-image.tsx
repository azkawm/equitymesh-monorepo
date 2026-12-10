import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { meta } from "@/lib/landing-content";

export const alt = meta.title;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
// rendered once at build time; required for the static export (npm run export)
export const dynamic = "force-static";

// EquityMesh OG card: the E/M monogram and wordmark, the brand line, on the dot plane.
// Geist from landing/assets/fonts (the geist package does not export its TTF files); OG images can't use woff2.
const font = (file: string) => readFile(join(process.cwd(), "assets/fonts", file));

export default async function OpengraphImage() {
  const [regular, semibold, bold] = await Promise.all([font("Geist-Regular.ttf"), font("Geist-SemiBold.ttf"), font("Geist-Bold.ttf")]);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          background: "#0A0A0B",
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(161,161,170,0.14) 1px, transparent 0)",
          backgroundSize: "28px 28px",
          color: "#E5E7EB",
          fontFamily: "Geist",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 40, fontWeight: 700, letterSpacing: -2, color: "#FFFFFF" }}>
          <svg width="68" height="44" viewBox="0 0 443 286">
            <path
              d="M0 0H182L293 117L394 0H443V286H374V119L293 211L207 120V172H63V223H245V286H0Z M63 61V109H199L153 61Z"
              fill="#00E5FF"
            />
          </svg>
          EquityMesh
        </div>
        <div style={{ display: "flex", flexDirection: "column", fontSize: 84, fontWeight: 600, letterSpacing: -4.2, lineHeight: 1.04, color: "#FFFFFF" }}>
          <span>Many chains.</span>
          <span style={{ color: "#00E5FF" }}>One price.</span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, color: "#A1A1AA" }}>
          <span>Autonomous price alignment for tokenized equities</span>
          <span style={{ color: "#00E5FF" }}>testnet prototype</span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Geist", data: regular, weight: 400, style: "normal" },
        { name: "Geist", data: semibold, weight: 600, style: "normal" },
        { name: "Geist", data: bold, weight: 700, style: "normal" },
      ],
    },
  );
}
