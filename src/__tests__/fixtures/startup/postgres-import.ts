// Run as its own process by startup.test.ts, with DATABASE_URL set and demo
// mode off. Importing the client must not create or seed an in-memory
// database. No query is made, so nothing connects to the URL.
import "@/lib/db/client";

const holder = globalThis as Record<symbol, unknown>;

console.log(
  `RESULT ${JSON.stringify({
    pglite: holder[Symbol.for("devsignals.pglite")] !== undefined,
    seeded: holder[Symbol.for("devsignals.demo.seed")] !== undefined,
  })}`,
);
process.exit(0);
