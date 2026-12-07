// Run as its own process by startup.test.ts, in demo mode. Starting the
// server must not create the in-memory database: a process that never
// imports the database client should never pay for one.
import { register } from "@/instrumentation";

await register();

const holder = globalThis as Record<symbol, unknown>;

console.log(
  `RESULT ${JSON.stringify({
    pglite: holder[Symbol.for("devsignals.pglite")] !== undefined,
    seeded: holder[Symbol.for("devsignals.demo.seed")] !== undefined,
  })}`,
);
process.exit(0);
