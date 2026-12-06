import { type NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { deployments } from "@/lib/db/schema";
import {
  deploymentEventSchema,
  toDeploymentRecord,
} from "@/lib/deployments/record";

/**
 * POST /api/deployments
 *
 * Manual deployment event recording endpoint for DORA metrics
 *
 * This endpoint allows manual recording of deployment events that occur outside
 * of automated CI/CD pipelines. Used for tracking deployments across all projects
 * for Deployment Frequency, Change Failure Rate, and MTTR calculations.
 *
 * Authentication: Requires DEPLOYMENT_API_KEY in Authorization header
 * Format: Authorization: Bearer <DEPLOYMENT_API_KEY>
 *
 * Usage:
 * ```bash
 * curl -X POST http://localhost:3000/api/deployments \
 *   -H "Authorization: Bearer your_api_key_here" \
 *   -H "Content-Type: application/json" \
 *   -d '{
 *     "environment": "production",
 *     "commitSha": "abc123...",
 *     "deployedAt": "2025-11-09T10:30:00Z",
 *     "projectName": "my-project",
 *     "orgName": "my-org",
 *     "status": "success",
 *     "deployedBy": "john.doe@example.com",
 *     "notes": "Hotfix deployment"
 *   }'
 * ```
 *
 * Response (201 Created):
 * ```json
 * {
 *   "success": true,
 *   "deployment": {
 *     "id": 123,
 *     "deploymentId": "deploy_1699527000_abc123",
 *     "environment": "production",
 *     ...
 *   }
 * }
 * ```
 */

/**
 * Validates API key from Authorization header
 */
function validateApiKey(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");

  if (!authHeader) {
    return false;
  }

  // Expected format: "Bearer <api_key>"
  const [scheme, token] = authHeader.split(" ");

  if (scheme !== "Bearer" || !token) {
    return false;
  }

  const expectedKey = process.env.DEPLOYMENT_API_KEY;

  if (!expectedKey) {
    console.error(
      "[API] DEPLOYMENT_API_KEY not configured in environment variables",
    );
    return false;
  }

  return token === expectedKey;
}

export async function POST(request: NextRequest) {
  try {
    // 1. Authentication check
    if (!validateApiKey(request)) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized",
          message:
            "Valid API key required. Provide Authorization: Bearer <key> header",
        },
        { status: 401 },
      );
    }

    // 2. Parse and validate request body
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid JSON",
          message: "Request body must be valid JSON",
        },
        { status: 400 },
      );
    }

    const validationResult = deploymentEventSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation error",
          message: "Invalid request body",
          details: validationResult.error.format(),
        },
        { status: 400 },
      );
    }

    const data = validationResult.data;

    // 3. Prepare deployment record
    const deploymentRecord = toDeploymentRecord(data);
    const { deploymentId } = deploymentRecord;

    // 4. Insert into database
    const [createdDeployment] = await db
      .insert(deployments)
      .values(deploymentRecord)
      .returning();

    console.log(
      `[API] Deployment recorded: ${deploymentId} (${data.environment}, ${data.projectName}, ${data.status})`,
    );

    // 5. Return success response
    return NextResponse.json(
      {
        success: true,
        deployment: createdDeployment,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("[API] Error recording deployment:", error);

    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
        message: "Failed to record deployment event",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
