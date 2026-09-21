export const PROJECT_TEMPLATES = [
  {
    emoji: "🐛",
    title: "Fix a bug",
    prompt:
      "Find and fix the bug described in the most recent open issue. Add a regression test that fails before the fix and passes after it.",
  },
  {
    emoji: "🧪",
    title: "Add tests",
    prompt:
      "Find the most important module that has no test coverage and add meaningful unit tests for it, following the testing conventions already used in this repo.",
  },
  {
    emoji: "📝",
    title: "Improve the README",
    prompt:
      "Update the README so a new contributor can get running: accurate setup steps, how to run the tests, and a short explanation of the project structure. Only document what the code actually does.",
  },
  {
    emoji: "♻️",
    title: "Refactor a module",
    prompt:
      "Identify the file with the most tangled logic and refactor it for clarity — extract well-named helpers and remove duplication — without changing behaviour. The existing tests must still pass.",
  },
  {
    emoji: "⚡",
    title: "Add a feature",
    prompt:
      "Add a small, well-scoped feature that fits the project's existing architecture and conventions. Include tests and update any docs that describe the behaviour you changed.",
  },
  {
    emoji: "🔒",
    title: "Harden input handling",
    prompt:
      "Review how untrusted input is validated at the project's entry points, and fix any missing or weak validation. Add tests covering the edge cases you find.",
  },
  {
    emoji: "🧹",
    title: "Remove dead code",
    prompt:
      "Find code that is genuinely unreachable or unused — unused exports, dead branches, orphaned files — and remove it. Be conservative: only remove what you can prove is unused.",
  },
  {
    emoji: "🏷️",
    title: "Improve types",
    prompt:
      "Find the weakest typing in the codebase (any, untyped params, missing return types) and tighten it without changing runtime behaviour. Make sure the type checker passes.",
  },
] as const;
