import { describe, expect, test } from "bun:test";
import {
  deploymentEventSchema,
  generateDeploymentId,
  toDeploymentRecord,
} from "@/lib/deployments/record";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const baseEvent = {
  environment: "production",
  commitSha: SHA,
  deployedAt: "2026-03-10T14:30:00Z",
  projectName: "storefront",
  orgName: "demo-org",
} as const;

describe("deploymentEventSchema", () => {
  test("defaults status to success", () => {
    expect(deploymentEventSchema.parse(baseEvent).status).toBe("success");
  });

  test.each([
    ["an unknown environment", { environment: "qa" }],
    ["a short commit sha", { commitSha: "abc123" }],
    ["a non-hex commit sha", { commitSha: "z".repeat(40) }],
    ["a date that is not ISO 8601", { deployedAt: "10 March 2026" }],
    ["an empty project name", { projectName: "" }],
    ["an unknown status", { status: "partial" }],
  ])("rejects %s", (_label, override) => {
    const result = deploymentEventSchema.safeParse({
      ...baseEvent,
      ...override,
    });
    expect(result.success).toBe(false);
  });
});

describe("generateDeploymentId", () => {
  test("combines the receive time and the short sha", () => {
    const id = generateDeploymentId(SHA, new Date("2026-03-10T14:30:00Z"));
    expect(id).toBe(`deploy_${Date.UTC(2026, 2, 10, 14, 30)}_a1b2c3d4`);
  });
});

describe("toDeploymentRecord", () => {
  test("maps a successful event to a row", () => {
    const event = deploymentEventSchema.parse({
      ...baseEvent,
      repoName: "storefront-web",
      deployedBy: "release-pipeline",
    });
    const record = toDeploymentRecord(event, "deploy_1");

    expect(record).toMatchObject({
      deploymentId: "deploy_1",
      environment: "production",
      projectName: "storefront",
      orgName: "demo-org",
      repoName: "storefront-web",
      deployedBy: "release-pipeline",
      commitSha: SHA,
      status: "success",
      isFailed: false,
      failureReason: null,
    });
    expect(record.startedAt).toEqual(new Date("2026-03-10T14:30:00Z"));
    expect(record.completedAt).toEqual(record.startedAt);
  });

  test("marks a failure and keeps the notes as the reason", () => {
    const event = deploymentEventSchema.parse({
      ...baseEvent,
      status: "failure",
      notes: "Health check failed",
    });
    const record = toDeploymentRecord(event, "deploy_2");

    expect(record.isFailed).toBe(true);
    expect(record.failureReason).toBe("Health check failed");
  });

  test("never invents pull request links, rollbacks or recovery times", () => {
    const record = toDeploymentRecord(
      deploymentEventSchema.parse({ ...baseEvent, status: "failure" }),
      "deploy_3",
    );
    expect(record.relatedPRs).toEqual([]);
    expect(record.isRollback).toBe(false);
    expect(record.rollbackOf).toBeNull();
    expect(record.recoveredAt).toBeNull();
  });

  test("leaves optional fields null when they are absent", () => {
    const record = toDeploymentRecord(deploymentEventSchema.parse(baseEvent));
    expect(record.repoName).toBeNull();
    expect(record.deployedBy).toBeNull();
    expect(record.notes).toBeNull();
    expect(record.deploymentId).toStartWith("deploy_");
  });
});
