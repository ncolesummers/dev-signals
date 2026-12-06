/**
 * The fixed moment the end-to-end suite runs at.
 *
 * The demo server is started with DEMO_NOW set to this value and each test
 * pins the browser clock to it, so the server's synthetic data and the
 * browser's idea of "this week" agree and never change between runs.
 */
export const DEMO_NOW = "2026-03-12T15:00:00Z"; // Thursday of 2026-W11

export const E2E_PORT = 3210;
