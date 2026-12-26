import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// The browser may only talk to this server. connect-src 'self' is the
// browser half of "nothing leaves this machine"; the server half is the
// egress chokepoint in src/server/egress.ts.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  poweredByHeader: false,
  // The showcase build goes to its own folder so it never clobbers a local build.
  // (On Vercel the build always uses .next.)
  distDir: process.env.FORGE_MODE?.trim() === "showcase" && !process.env.VERCEL ? ".next-showcase" : ".next",
  serverExternalPackages: ["typescript", "esbuild"],
  // The Scorecard reads committed result files at request time.
  outputFileTracingIncludes: { "/scorecard/**": ["./evaluation/results/**/*.json"], "/api/**": ["./evaluation/results/**/*.json", "./public/tapes/**"] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default config;
