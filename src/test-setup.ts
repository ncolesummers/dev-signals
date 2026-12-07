/**
 * Test setup for the Bun test runner.
 *
 * Sets test-only environment defaults and registers a happy-dom window as
 * the global DOM, so component tests can render without a browser.
 */

import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Test-only defaults so every suite runs the same way locally and in CI.
// NODE_ENV=test routes the database client to in-memory PGlite, and the
// deployments endpoint tests need a key to authenticate against.
process.env.DEPLOYMENT_API_KEY ??= "test_api_key_12345";

// Bun's own fetch, Request and Response stay in place. The route handler
// tests construct requests with them, and happy-dom's versions enforce
// browser rules (such as same-origin) that do not apply on the server.
const { fetch, Request, Response, Headers, FormData } = globalThis;

GlobalRegistrator.register({ url: "http://localhost:3000" });

Object.assign(globalThis, { fetch, Request, Response, Headers, FormData });
