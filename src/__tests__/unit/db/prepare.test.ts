import {
  afterAll,
  afterEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { prepareDatabase } from "@/lib/db/prepare";

const SEEDED = { pullRequests: 4, ciRuns: 3, flakyRuns: 2, deployments: 1 };

describe("prepareDatabase", () => {
  const log = spyOn(console, "log").mockImplementation(() => {});

  afterEach(() => {
    log.mockClear();
  });

  afterAll(() => {
    log.mockRestore();
  });

  test("seeds in demo mode and waits for the seeding to finish", async () => {
    let finished = false;
    const seed = mock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished = true;
      return SEEDED;
    });

    await prepareDatabase("demo", seed);

    expect(seed).toHaveBeenCalledTimes(1);
    expect(finished).toBe(true);
  });

  test("logs what was seeded and how long it took", async () => {
    await prepareDatabase("demo", async () => SEEDED);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(
      /^\[Demo\] Seeded synthetic data in \d+ms: 4 pull requests, 3 pipeline runs \(2 flaky\), 1 deployments$/,
    );
  });

  test.each(["postgres", "test"] as const)(
    "does not seed in %s mode",
    async (mode) => {
      const seed = mock(async () => SEEDED);

      await prepareDatabase(mode, seed);

      expect(seed).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  test("a failed seeding fails the import instead of leaving a partial database in use", async () => {
    const seed = async () => {
      throw new Error("The demo database already contains data.");
    };

    await expect(prepareDatabase("demo", seed)).rejects.toThrow(
      "already contains data",
    );
  });
});
