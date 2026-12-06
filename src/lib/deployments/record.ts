/**
 * Validation and row mapping for deployment events.
 *
 * Shared by the POST /api/deployments route and the demo seeder, so both
 * write rows of exactly the same shape.
 */

import { z } from "zod";
import type { NewDeployment } from "@/lib/db/schema";

export const deploymentEventSchema = z.object({
  environment: z.enum(["production", "staging", "development"], {
    message: "environment must be one of: production, staging, development",
  }),
  commitSha: z
    .string()
    .length(40, "commitSha must be exactly 40 characters (Git SHA-1 hash)")
    .regex(/^[a-f0-9]+$/i, "commitSha must be a valid hexadecimal hash"),
  deployedAt: z
    .string()
    .datetime({ message: "deployedAt must be a valid ISO 8601 timestamp" }),
  projectName: z
    .string()
    .min(1, "projectName is required")
    .max(255, "projectName must be 255 characters or less"),
  orgName: z
    .string()
    .min(1, "orgName is required")
    .max(255, "orgName must be 255 characters or less"),
  status: z
    .enum(["success", "failure"], {
      message: "status must be either: success, failure",
    })
    .default("success"),
  deployedBy: z
    .string()
    .max(255, "deployedBy must be 255 characters or less")
    .optional(),
  notes: z.string().optional(),
  repoName: z
    .string()
    .max(255, "repoName must be 255 characters or less")
    .optional(),
});

export type DeploymentEvent = z.infer<typeof deploymentEventSchema>;

/**
 * Builds a unique deployment ID: deploy_<epoch ms>_<short sha>.
 */
export function generateDeploymentId(
  commitSha: string,
  receivedAt: Date = new Date(),
): string {
  return `deploy_${receivedAt.getTime()}_${commitSha.substring(0, 8)}`;
}

/**
 * Maps a validated deployment event to a `deployments` row.
 *
 * An event is a single point in time, so started and completed are the same
 * instant. Events carry no pull request links or recovery information.
 */
export function toDeploymentRecord(
  event: DeploymentEvent,
  deploymentId: string = generateDeploymentId(event.commitSha),
): NewDeployment {
  const deployedAt = new Date(event.deployedAt);
  const isFailed = event.status === "failure";

  return {
    deploymentId,
    environment: event.environment,
    repoName: event.repoName ?? null,
    orgName: event.orgName,
    projectName: event.projectName,
    commitSha: event.commitSha,
    deployedBy: event.deployedBy ?? null,
    notes: event.notes ?? null,
    status: event.status,
    startedAt: deployedAt,
    completedAt: deployedAt,
    isFailed,
    failureReason: isFailed ? (event.notes ?? null) : null,
    isRollback: false,
    rollbackOf: null,
    recoveredAt: null,
    relatedPRs: [],
  };
}
