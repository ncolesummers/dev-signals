import { describe, expect, test } from "bun:test";
import { CommentType } from "azure-devops-node-api/interfaces/GitInterfaces";
import {
  calculateApprovedAt,
  calculateFirstReviewAt,
  countChangedFiles,
} from "@/lib/ingestion/transformers/transform-pr";
import {
  createApprover,
  createComment,
  createPRWithApprovalButNoComment,
  createPRWithCommentsButNoApproval,
  createPRWithDeletedThreads,
  createPRWithEmptyThreads,
  createPRWithMultipleReviewers,
  createPRWithNoReviews,
  createPRWithRejection,
  createPRWithSingleReview,
  createRejecter,
  createThread,
} from "../fixtures/azure-devops-api-responses";

// Review timestamps derived from a pull request's comment threads and
// reviewer votes.

describe("calculateFirstReviewAt()", () => {
  test("should return earliest thread published date from valid threads", () => {
    const scenario = createPRWithSingleReview();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toEqual(scenario.expectedFirstReview);
  });

  test("should return earliest thread when multiple reviewers comment at different times", () => {
    const scenario = createPRWithMultipleReviewers();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toEqual(scenario.expectedFirstReview);
  });

  test("should return null when no threads exist", () => {
    const scenario = createPRWithNoReviews();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toBeNull();
  });

  test("should ignore deleted threads when calculating first review", () => {
    const scenario = createPRWithDeletedThreads();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toEqual(scenario.expectedFirstReview);
  });

  test("should ignore empty threads (no comments)", () => {
    const scenario = createPRWithEmptyThreads();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toEqual(scenario.expectedFirstReview);
  });

  test("should use the comment's own time when the thread has none", () => {
    const scenario = createPRWithSingleReview();
    const threads = scenario.threads.map((thread) => ({
      ...thread,
      publishedDate: undefined,
    }));

    expect(calculateFirstReviewAt(threads)).toEqual(
      scenario.expectedFirstReview,
    );
  });

  test("should return null when neither thread nor comments have a time", () => {
    const scenario = createPRWithSingleReview();
    const threads = scenario.threads.map((thread) => ({
      ...thread,
      publishedDate: undefined,
      comments: thread.comments?.map((comment) => ({
        ...comment,
        publishedDate: undefined,
      })),
    }));

    expect(calculateFirstReviewAt(threads)).toBeNull();
  });

  test("should return date instance, not string", () => {
    const scenario = createPRWithSingleReview();

    const result = calculateFirstReviewAt(scenario.threads);

    expect(result).toBeInstanceOf(Date);
  });
});

describe("calculateApprovedAt()", () => {
  test("should return approval timestamp when approver has matching thread", () => {
    const scenario = createPRWithSingleReview();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toEqual(scenario.expectedApproval);
  });

  test("should return earliest approval when multiple approvers comment", () => {
    const scenario = createPRWithMultipleReviewers();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toEqual(scenario.expectedApproval);
  });

  test("should return null when no approvers exist (vote !== 10)", () => {
    const scenario = createPRWithCommentsButNoApproval();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toBeNull();
  });

  test("should return null when approver has no matching threads", () => {
    const scenario = createPRWithApprovalButNoComment();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toBeNull();
  });

  test("should return null when reviewer rejected (vote = -10)", () => {
    const scenario = createPRWithRejection();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toBeNull();
  });

  test("should ignore deleted threads when matching approvers", () => {
    const scenario = createPRWithDeletedThreads();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    // Should still find the approval from the active thread
    expect(result).toEqual(scenario.expectedApproval);
  });

  test("should ignore empty threads when matching approvers", () => {
    const scenario = createPRWithEmptyThreads();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toEqual(scenario.expectedApproval);
  });

  test("should match approver by displayName", () => {
    const scenario = createPRWithSingleReview();

    // Ensure matching by displayName works
    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).not.toBeNull();
  });

  test("should match approver by uniqueName", () => {
    const scenario = createPRWithSingleReview();

    // Modify thread to match by uniqueName instead of displayName
    const modifiedThreads = scenario.threads.map((thread) => ({
      ...thread,
      comments: thread.comments?.map((comment) => ({
        ...comment,
        author: {
          ...comment.author,
          displayName: "Different Name", // Won't match
          uniqueName: scenario.reviewers[0].uniqueName, // Will match
        },
      })),
    }));

    const result = calculateApprovedAt(scenario.reviewers, modifiedThreads);

    expect(result).not.toBeNull();
  });

  test("should match approver by id", () => {
    const scenario = createPRWithSingleReview();

    // Modify thread to match by id instead
    const modifiedThreads = scenario.threads.map((thread) => ({
      ...thread,
      comments: thread.comments?.map((comment) => ({
        ...comment,
        author: {
          displayName: "Different Name",
          uniqueName: "different@email.com",
          id: scenario.reviewers[0].id, // Will match by ID
        },
      })),
    }));

    const result = calculateApprovedAt(scenario.reviewers, modifiedThreads);

    expect(result).not.toBeNull();
  });

  test("should return date instance, not string", () => {
    const scenario = createPRWithSingleReview();

    const result = calculateApprovedAt(scenario.reviewers, scenario.threads);

    expect(result).toBeInstanceOf(Date);
  });

  test("should handle threads without author information", () => {
    const scenario = createPRWithSingleReview();

    // Remove author from comments
    const threadsWithoutAuthor = scenario.threads.map((thread) => ({
      ...thread,
      comments: thread.comments?.map((comment) => ({
        ...comment,
        author: undefined,
      })),
    }));

    const result = calculateApprovedAt(
      scenario.reviewers,
      threadsWithoutAuthor,
    );

    expect(result).toBeNull();
  });
});

// ============================================================================
// What counts as a review
// ============================================================================

const AUTHOR = { id: "author-1", displayName: "Test Author" };
const T0 = new Date("2026-03-02T09:00:00Z");
const hoursLater = (hours: number) =>
  new Date(T0.getTime() + hours * 60 * 60 * 1000);

function voteThread(vote: number, publishedDate: Date) {
  return createThread({
    publishedDate,
    comments: [
      createComment({ publishedDate, commentType: CommentType.System }),
    ],
    properties: {
      CodeReviewThreadType: { $type: "System.String", $value: "VoteUpdate" },
      CodeReviewVoteResult: { $type: "System.String", $value: String(vote) },
    },
  });
}

describe("calculateFirstReviewAt() with the pull request author", () => {
  test("ignores a thread the author started", () => {
    const threads = [
      createThread({
        publishedDate: hoursLater(1),
        comments: [
          createComment({ publishedDate: hoursLater(1), author: AUTHOR }),
        ],
      }),
    ];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toBeNull();
  });

  test("uses a reviewer's reply inside a thread the author started", () => {
    const threads = [
      createThread({
        publishedDate: hoursLater(1),
        comments: [
          createComment({ publishedDate: hoursLater(1), author: AUTHOR }),
          createComment({ publishedDate: hoursLater(5) }),
        ],
      }),
    ];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toEqual(hoursLater(5));
  });

  test("ignores system messages such as a reviewer being added", () => {
    const threads = [
      createThread({
        publishedDate: hoursLater(1),
        comments: [
          createComment({
            publishedDate: hoursLater(1),
            commentType: CommentType.System,
          }),
        ],
      }),
      createThread({
        publishedDate: hoursLater(6),
        comments: [createComment({ publishedDate: hoursLater(6) })],
      }),
    ];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toEqual(hoursLater(6));
  });

  test("ignores deleted comments", () => {
    const threads = [
      createThread({
        publishedDate: hoursLater(1),
        comments: [
          createComment({ publishedDate: hoursLater(1), isDeleted: true }),
        ],
      }),
    ];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toBeNull();
  });

  test.each([
    ["approve", 10],
    ["approve with suggestions", 5],
    ["wait for author", -5],
    ["reject", -10],
  ])("counts a vote to %s as a review", (_label, vote) => {
    const threads = [voteThread(vote, hoursLater(3))];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toEqual(hoursLater(3));
  });

  test("does not count a vote reset as a review", () => {
    expect(
      calculateFirstReviewAt([voteThread(0, hoursLater(3))], AUTHOR),
    ).toBeNull();
  });

  test("returns the earlier of a vote and a comment", () => {
    const threads = [
      createThread({
        publishedDate: hoursLater(8),
        comments: [createComment({ publishedDate: hoursLater(8) })],
      }),
      voteThread(-5, hoursLater(4)),
    ];

    expect(calculateFirstReviewAt(threads, AUTHOR)).toEqual(hoursLater(4));
  });

  test("ignores a thread whose vote properties are malformed", () => {
    const thread = createThread({
      publishedDate: hoursLater(2),
      comments: [
        createComment({
          publishedDate: hoursLater(2),
          commentType: CommentType.System,
        }),
      ],
      properties: {
        CodeReviewThreadType: { $value: "VoteUpdate" },
        CodeReviewVoteResult: { $value: "not-a-number" },
      },
    });

    expect(calculateFirstReviewAt([thread], AUTHOR)).toBeNull();
  });
});

describe("calculateApprovedAt() with vote threads", () => {
  test("uses the time of the approving vote, not of an earlier comment", () => {
    const approver = createApprover();
    const threads = [
      createThread({
        publishedDate: hoursLater(2),
        comments: [
          createComment({ publishedDate: hoursLater(2), author: approver }),
        ],
      }),
      voteThread(10, hoursLater(9)),
    ];

    expect(calculateApprovedAt([approver], threads)).toEqual(hoursLater(9));
  });

  test("uses the earliest approving vote when there are several", () => {
    const threads = [
      voteThread(10, hoursLater(9)),
      voteThread(10, hoursLater(7)),
    ];

    expect(calculateApprovedAt([createApprover()], threads)).toEqual(
      hoursLater(7),
    );
  });

  test("does not treat a non-approving vote as the approval", () => {
    const threads = [voteThread(-5, hoursLater(3))];

    expect(calculateApprovedAt([createApprover()], threads)).toBeNull();
  });

  test("returns null when nobody currently approves, even with an old approving vote", () => {
    const threads = [voteThread(10, hoursLater(3))];

    expect(calculateApprovedAt([createRejecter()], threads)).toBeNull();
  });
});

describe("countChangedFiles()", () => {
  test("counts one per file", () => {
    expect(
      countChangedFiles([
        { item: { path: "/src/a.ts" } },
        { item: { path: "/src/b.ts" } },
      ]),
    ).toBe(2);
  });

  test("returns 0 for no changes", () => {
    expect(countChangedFiles([])).toBe(0);
  });

  test("skips folder entries", () => {
    expect(
      countChangedFiles([
        { item: { path: "/src", isFolder: true } },
        { item: { path: "/src/a.ts" } },
      ]),
    ).toBe(1);
  });

  test("counts a file once when several entries mention it", () => {
    expect(
      countChangedFiles([
        { item: { path: "/src/a.ts" } },
        { item: { path: "/src/a.ts" } },
      ]),
    ).toBe(1);
  });

  test("uses the original path of a deleted file that has no item path", () => {
    expect(
      countChangedFiles([{ originalPath: "/src/old.ts" }, { item: {} }]),
    ).toBe(2);
  });
});
