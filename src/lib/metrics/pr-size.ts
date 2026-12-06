/**
 * Pull request size buckets.
 *
 * This module has no database imports, so the dashboard can use it in the
 * browser.
 */

/**
 * Largest number of files changed for each size bucket. XL is anything
 * above the L limit.
 *
 * Size is measured in files because Azure DevOps does not report lines
 * added or deleted for a pull request.
 */
export const PR_SIZE_LIMITS = { xs: 2, s: 5, m: 10, l: 20 } as const;

export type PRSize = "xs" | "s" | "m" | "l" | "xl";

/** Buckets from smallest to largest, with the range of files each covers */
export const PR_SIZES: { key: PRSize; label: string; files: string }[] = [
  { key: "xs", label: "XS", files: `1 to ${PR_SIZE_LIMITS.xs} files` },
  {
    key: "s",
    label: "S",
    files: `${PR_SIZE_LIMITS.xs + 1} to ${PR_SIZE_LIMITS.s} files`,
  },
  {
    key: "m",
    label: "M",
    files: `${PR_SIZE_LIMITS.s + 1} to ${PR_SIZE_LIMITS.m} files`,
  },
  {
    key: "l",
    label: "L",
    files: `${PR_SIZE_LIMITS.m + 1} to ${PR_SIZE_LIMITS.l} files`,
  },
  { key: "xl", label: "XL", files: `more than ${PR_SIZE_LIMITS.l} files` },
];
