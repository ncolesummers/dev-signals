"use client";

import { AlertCircle, Minus, TrendingDown, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { MetricStatus } from "@/lib/dashboard/status";
import { cn } from "@/lib/utils";

export type { MetricStatus };

export interface MetricCardProps {
  /**
   * The name of the metric (e.g., "Deployment Frequency")
   */
  name: string;

  /**
   * The metric value to display
   */
  value: string | number | null;

  /**
   * Unit of measurement (e.g., "deployments", "hours", "%")
   */
  unit?: string;

  /**
   * Optional description of the metric
   */
  description?: string;

  /**
   * Status indicator for color coding
   * - success: Green (on target)
   * - warning: Yellow (needs attention)
   * - critical: Red (off target)
   */
  status: MetricStatus | null;

  /**
   * Trend direction compared to previous period
   * - "up": Metric increased
   * - "down": Metric decreased
   * - "same": No significant change
   */
  trend?: "up" | "down" | "same";

  /**
   * Whether the trend is an improvement. Up is good for some metrics and
   * bad for others, so the colour follows this and not the direction.
   * @default "neutral"
   */
  trendSentiment?: "good" | "bad" | "neutral";

  /**
   * A second line under the value, such as the 90th percentile and the
   * sample size
   */
  detail?: string;

  /**
   * Whether the metric is currently loading
   */
  isLoading?: boolean;

  /**
   * Error message if metric failed to load
   */
  error?: string;

  /**
   * Callback for retry button when error occurs
   */
  onRetry?: () => void;

  /**
   * Additional aria-label for accessibility
   */
  ariaLabel?: string;
}

/**
 * MetricCard Component
 *
 * Displays a DORA or flow metric with:
 * - Metric name and value
 * - Color-coded status badge (green/yellow/red)
 * - Trend indicator (up/down/same)
 * - Loading and error states
 * - Accessibility support
 *
 * @example
 * ```tsx
 * <MetricCard
 *   name="Deployment Frequency"
 *   value={7}
 *   unit="deployments"
 *   status="success"
 *   trend="up"
 *   description="Number of production deployments this week"
 * />
 * ```
 */
export function MetricCard({
  name,
  value,
  unit,
  description,
  status,
  trend,
  trendSentiment = "neutral",
  detail,
  isLoading = false,
  error,
  onRetry,
  ariaLabel,
}: MetricCardProps) {
  // Status badge variants
  const statusConfig = {
    success: {
      variant: "default" as const,
      label: "On Target",
      className: "bg-green-700 hover:bg-green-700 text-white border-green-700",
    },
    warning: {
      variant: "secondary" as const,
      label: "Needs Attention",
      className:
        "bg-amber-200 hover:bg-amber-200 text-amber-950 border-amber-300",
    },
    critical: {
      variant: "destructive" as const,
      label: "Off Target",
      className: "bg-red-700 hover:bg-red-700 text-white border-red-700",
    },
  };

  // Trend icon components
  const trendIcons = {
    up: TrendingUp,
    down: TrendingDown,
    same: Minus,
  };

  const TrendIcon = trend ? trendIcons[trend] : null;

  // Format value for display
  const formattedValue =
    value !== null && value !== undefined ? String(value) : "N/A";

  return (
    // biome-ignore lint/a11y/useSemanticElements: Card component requires role="article" for proper accessibility
    <Card
      className="w-full"
      aria-label={ariaLabel || `${name} metric card`}
      role="article"
    >
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle className="text-lg">{name}</CardTitle>
            {description && (
              <CardDescription className="mt-1">{description}</CardDescription>
            )}
          </div>
          {!isLoading && !error && status && (
            <Badge
              variant={statusConfig[status].variant}
              className={cn(
                "shrink-0 whitespace-nowrap",
                statusConfig[status].className,
              )}
              aria-label={`Status: ${statusConfig[status].label}`}
            >
              {statusConfig[status].label}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            {/* biome-ignore lint/a11y/useSemanticElements: Custom spinner styling requires div */}
            <div
              className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent"
              role="status"
              aria-label="Loading metric data"
            />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center space-y-4 py-8">
            <AlertCircle
              className="h-12 w-12 text-destructive"
              aria-hidden="true"
            />
            <p className="text-sm text-muted-foreground" role="alert">
              {error}
            </p>
            {onRetry && (
              <Button
                variant="outline"
                size="sm"
                onClick={onRetry}
                aria-label="Retry loading metric"
              >
                Retry
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-baseline justify-between">
              <div className="flex items-baseline space-x-2">
                {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-label provides screen reader context for metric value */}
                <span
                  className="text-4xl font-bold"
                  aria-label={`Value: ${formattedValue}${unit ? ` ${unit}` : ""}`}
                >
                  {formattedValue}
                </span>
                {unit && (
                  <span className="text-lg text-muted-foreground">{unit}</span>
                )}
              </div>

              {TrendIcon && (
                // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-label provides screen reader context for trend direction
                <div
                  className={cn("flex items-center space-x-1", {
                    "text-green-700 dark:text-green-500":
                      trendSentiment === "good",
                    "text-red-700 dark:text-red-500": trendSentiment === "bad",
                    "text-muted-foreground": trendSentiment === "neutral",
                  })}
                  aria-label={`Trend: ${trend}`}
                >
                  <TrendIcon className="h-5 w-5" aria-hidden="true" />
                  <span className="sr-only">
                    {trend === "up" && "Trending up"}
                    {trend === "down" && "Trending down"}
                    {trend === "same" && "No change"}
                    {trendSentiment === "good" &&
                      " from the week before, an improvement"}
                    {trendSentiment === "bad" &&
                      " from the week before, a regression"}
                  </span>
                </div>
              )}
            </div>
            {detail && (
              <p className="text-sm text-muted-foreground">{detail}</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
