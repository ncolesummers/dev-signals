import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // PGlite loads its WebAssembly build from its own package directory, so it
  // has to stay a regular Node dependency instead of being bundled.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Demo mode applies these files to the in-memory database when it is created.
  outputFileTracingIncludes: {
    "/**": ["./drizzle/migrations/**/*"],
  },
};

export default nextConfig;
