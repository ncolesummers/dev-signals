/**
 * Test setup file for Bun test runner
 * Configures the DOM environment using happy-dom and sets test-only
 * environment defaults
 */

import { Window } from "happy-dom";

// Test-only defaults so every suite runs the same way locally and in CI.
// NODE_ENV=test routes the database client to in-memory PGlite, and the
// deployments endpoint tests need a key to authenticate against.
process.env.DEPLOYMENT_API_KEY ??= "test_api_key_12345";

// Create a happy-dom window instance
const window = new Window();

// Assign DOM globals to the global object
// Note: Using 'as unknown as' pattern to bridge incompatible type systems.
// This is necessary because happy-dom's type definitions conflict with TypeScript's
// built-in DOM lib types and Next.js augmentations. The double assertion through
// 'unknown' is safer than 'as any' because it makes the type conversion explicit.
global.window = window as unknown as typeof globalThis.window;
global.document = window.document as unknown as typeof globalThis.document;
global.navigator = window.navigator as unknown as typeof globalThis.navigator;
global.HTMLElement =
  window.HTMLElement as unknown as typeof globalThis.HTMLElement;
global.Element = window.Element as unknown as typeof globalThis.Element;
global.Node = window.Node as unknown as typeof globalThis.Node;
global.DocumentFragment =
  window.DocumentFragment as unknown as typeof globalThis.DocumentFragment;

// Globals the select component reaches for when its list opens
global.MutationObserver =
  window.MutationObserver as unknown as typeof globalThis.MutationObserver;
global.getComputedStyle = window.getComputedStyle.bind(
  window,
) as unknown as typeof globalThis.getComputedStyle;

// Add missing Web APIs that PGlite needs
global.window.encodeURIComponent = encodeURIComponent;
global.window.decodeURIComponent = decodeURIComponent;
// Location type requires explicit unknown assertion due to string union in global type
(global.window as { location: unknown }).location = window.location;
