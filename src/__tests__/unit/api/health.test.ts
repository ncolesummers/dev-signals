import { afterEach, describe, expect, test } from "bun:test";
import { GET } from "@/app/api/health/route";
import packageJson from "../../../../package.json";

describe("GET /api/health", () => {
  const original = process.env.VERCEL_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = original;
  });

  test("reports that the service is up, with its version", async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.service).toBe("DevSignals");
    expect(body.version).toBe(packageJson.version);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  test("names the Vercel deployment that answered", async () => {
    process.env.VERCEL_URL = "dev-signals-abc123-team.vercel.app";

    const body = await (await GET()).json();

    expect(body.deployment).toBe("dev-signals-abc123-team.vercel.app");
  });

  test("reports no deployment when not running on Vercel", async () => {
    delete process.env.VERCEL_URL;

    const body = await (await GET()).json();

    expect(body.deployment).toBeNull();
  });
});
