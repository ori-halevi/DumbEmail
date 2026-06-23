import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit a self-contained server bundle (.next/standalone) so the Docker image
  // can run `node server.js` with a minimal node_modules instead of the full
  // dev tree. No effect on `next dev` / the Windows run.bat flow.
  output: "standalone",
  // imapflow, mailparser and better-sqlite3 are native/Node-only — keep them
  // out of the bundler so they run as real server packages.
  serverExternalPackages: ["better-sqlite3", "imapflow", "mailparser"],
  eslint: {
    // The app ships its own lint flow; don't fail dev builds on lint.
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
