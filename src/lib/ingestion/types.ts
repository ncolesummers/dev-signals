/**
 * Shared Type Definitions for Azure DevOps Ingestion
 *
 * This module contains common types used across PR and CI run ingestion modules.
 */

import type { WebApi } from "azure-devops-node-api";
import type { DeploymentDerivationResult, DeploymentRule } from "./deployments";

// ============================================================================
// Configuration Types
// ============================================================================

/**
 * Azure DevOps configuration extracted from environment variables
 */
export interface AzureDevOpsConfig {
  /** Personal Access Token for Azure DevOps API */
  pat: string;
  /** Organization name in Azure DevOps */
  org: string;
  /** List of project names to exclude from ingestion */
  excludeProjects: string[];
  /** Request timeout in milliseconds (default: 30000) */
  requestTimeout: number;
  /** Maximum number of retry attempts (default: 3) */
  maxRetries: number;
  /** Rate limit threshold in requests per minute (default: 200) */
  rateLimitPerMinute: number;
  /** Which pipeline runs count as production deployments */
  deployment: DeploymentRule;
}

/**
 * Everything an ingestion run depends on from outside the database
 */
export interface IngestionContext {
  config: AzureDevOpsConfig;
  /** Azure DevOps API connection. Tests supply a fake. */
  connection: WebApi;
  /** The run's current time. History is fetched for the 90 days before it. */
  now: Date;
  /** First retry backoff in milliseconds */
  retryDelayMs: number;
}

/** How far back ingestion looks */
export const INGESTION_WINDOW_DAYS = 90;

// ============================================================================
// Ingestion Result Types
// ============================================================================

/**
 * Error encountered during ingestion
 */
export interface IngestionError {
  /** Project name where error occurred (optional) */
  project?: string;
  /** Human-readable error message */
  message: string;
  /** Message from the underlying error, if there was one */
  error?: string;
}

/**
 * Base result interface for all ingestion operations
 */
export interface BaseIngestionResult {
  /** Whether the overall ingestion succeeded */
  success: boolean;
  /** Number of projects processed */
  projectsProcessed: number;
  /** List of errors encountered */
  errors: IngestionError[];
  /**
   * Deployments derived from stored pipeline runs after this run. Absent
   * when ingestion could not start.
   */
  deployments?: DeploymentDerivationResult;
}

/**
 * Result of PR ingestion operation
 */
export interface IngestionResult extends BaseIngestionResult {
  /** Number of PRs newly inserted */
  prsIngested: number;
  /** Number of PRs updated with newer data */
  prsUpdated: number;
  /** Number of PRs enriched with review timestamps */
  prsEnriched: number;
  /** Number of PRs with review data */
  prsWithReviews: number;
  /** Number of PRs with approval data */
  prsWithApprovals: number;
  /** Closed pull requests already stored in full, skipped without API calls */
  prsUnchanged: number;
  /** Number of errors during enrichment */
  enrichmentErrors: number;
}

/**
 * Result of CI run ingestion operation
 */
export interface CIIngestionResult extends BaseIngestionResult {
  /** Number of CI runs newly inserted */
  runsIngested: number;
  /** Number of CI runs updated with newer data */
  runsUpdated: number;
  /** Number of runs identified as flaky */
  flakyRunsDetected: number;
}

/**
 * Result of PR ingestion for a single project
 */
export interface ProjectIngestionResult {
  /** Name of the project */
  projectName: string;
  /** Number of PRs newly inserted */
  prsIngested: number;
  /** Number of PRs updated with newer data */
  prsUpdated: number;
  /** Number of PRs enriched with review timestamps */
  prsEnriched: number;
  /** Number of PRs with review data */
  prsWithReviews: number;
  /** Number of PRs with approval data */
  prsWithApprovals: number;
  /** Closed pull requests already stored in full, skipped without API calls */
  prsUnchanged: number;
  /** Number of errors during enrichment */
  enrichmentErrors: number;
  /** Errors encountered during project ingestion */
  errors: IngestionError[];
}

/**
 * Result of CI run ingestion for a single project
 */
export interface ProjectCIIngestionResult {
  /** Name of the project */
  projectName: string;
  /** Number of CI runs newly inserted */
  runsIngested: number;
  /** Number of CI runs updated with newer data */
  runsUpdated: number;
  /** Errors encountered during project ingestion */
  errors: IngestionError[];
}
