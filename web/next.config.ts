import type { NextConfig } from "next";

// Extra hosts allowed to open the dev server (LAN IPs, tailnet names), comma-separated.
// Set BB_ALLOWED_DEV_ORIGINS in web/.env.local, e.g. "192.168.1.20,my-pc.example.ts.net".
const allowedDevOrigins = (process.env.BB_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  devIndicators: { position: "top-right" },
  allowedDevOrigins,
  // The benchmark page used to live at /compare.
  redirects: async () => [{ source: "/compare", destination: "/benchmark", permanent: true }],
};

export default nextConfig;
