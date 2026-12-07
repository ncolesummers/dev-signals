import { NextResponse } from "next/server";
import packageJson from "../../../../package.json";

/**
 * Health check endpoint
 * Returns 200 OK if the application is running
 *
 * `deployment` is the host name of the Vercel deployment that answered, or
 * null anywhere else. The production workflow reads it to know when the
 * public address has switched to the deployment it just made.
 */
export async function GET() {
  return NextResponse.json(
    {
      status: "ok",
      timestamp: new Date().toISOString(),
      service: "DevSignals",
      version: packageJson.version,
      deployment: process.env.VERCEL_URL ?? null,
    },
    { status: 200 },
  );
}
