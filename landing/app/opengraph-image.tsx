import { ImageResponse } from "next/og";
import { meta } from "@/lib/landing-content";

export const alt = meta.title;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
// rendered once at build time; required for the static export (npm run export)
export const dynamic = "force-static";

// Original OG graphic from the mesh motif: two pools, the agent, converging paths.
export default function OpengraphImage() {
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
          background: "#050505",
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(161,161,166,0.16) 1px, transparent 0)",
          backgroundSize: "28px 28px",
          color: "#F5F5F4",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 30, fontWeight: 600 }}>
          <svg width="44" height="44" viewBox="0 0 24 24">
            <path d="M4 6.5 12 12M20 4.5 12 12M9 20.5 12 12" stroke="#F5F5F4" strokeWidth="1.5" fill="none" />
            <rect x="9.75" y="9.75" width="4.5" height="4.5" fill="#55DDE0" />
            <circle cx="4" cy="6.5" r="2.25" fill="#F5F5F4" />
            <circle cx="20" cy="4.5" r="2.25" fill="#F5F5F4" />
            <circle cx="9" cy="20.5" r="2.25" fill="#F5F5F4" />
          </svg>
          EquityMesh
        </div>
        <div style={{ display: "flex", flexDirection: "column", fontSize: 76, fontWeight: 600, letterSpacing: -3, lineHeight: 1.04 }}>
          <span>Fragmented markets.</span>
          <span style={{ color: "#A1A1A6" }}>Autonomous coordination.</span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22, color: "#A1A1A6" }}>
          <span>Agent-powered market quality infrastructure for tokenized equities</span>
          <span style={{ color: "#55DDE0" }}>testnet prototype</span>
        </div>
      </div>
    ),
    size,
  );
}
