export interface PromptTemplate {
  emoji: string;
  title: string;
  prompt: string;
}

/** Starter prompts per mode, shown as chips under the composer. */
export const TEMPLATES_BY_MODE: Record<string, readonly PromptTemplate[]> = {
  chat: [
    {
      emoji: "💡",
      title: "Explain something",
      prompt:
        "Explain how database indexes actually work, and when adding one makes things slower.",
    },
    {
      emoji: "🧭",
      title: "Help me decide",
      prompt:
        "I need to pick between SQLite and Postgres for a side project with maybe a few hundred users. Which would you choose and why?",
    },
    {
      emoji: "🔍",
      title: "Review my code",
      prompt:
        "I'll paste a function — tell me what's wrong with it and how you'd rewrite it.",
    },
    {
      emoji: "🐞",
      title: "Debug with me",
      prompt:
        "My app works locally but breaks in production. Walk me through how to narrow that down.",
    },
    {
      emoji: "📚",
      title: "Learn a concept",
      prompt:
        "I keep hearing about eventual consistency but I don't really get it. Explain it with a concrete example.",
    },
  ],

  website: [
    {
      emoji: "🎬",
      title: "Netflix clone",
      prompt:
        "Build a Netflix-style homepage with a hero banner, movie rows, responsive cards, and a modal for details using mock data and local state. Use dark mode.",
    },
    {
      emoji: "📦",
      title: "Admin dashboard",
      prompt:
        "Create an admin dashboard with a sidebar, stat cards, a chart area, and a table with filtering and pagination using local state.",
    },
    {
      emoji: "☕",
      title: "Landing page",
      prompt:
        "Build a landing page for a coffee shop with a nav bar, hero section, a grid of featured drinks, and a footer.",
    },
    {
      emoji: "🗂️",
      title: "Kanban board",
      prompt:
        "Build a kanban board with drag-and-drop, plus adding and removing tasks with local state. Consistent spacing and hover states.",
    },
    {
      emoji: "🛍️",
      title: "Store page",
      prompt:
        "Build a store page with category filters, a product grid, and cart logic to add and remove items using local state.",
    },
  ],

  repo: [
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
        "Find the most important module with no test coverage and add meaningful unit tests, following the conventions already used in this repo.",
    },
    {
      emoji: "📝",
      title: "Improve the README",
      prompt:
        "Update the README so a new contributor can get running: accurate setup steps, how to run the tests, and a short tour of the structure.",
    },
    {
      emoji: "♻️",
      title: "Refactor a module",
      prompt:
        "Find the file with the most tangled logic and refactor it for clarity without changing behaviour. The existing tests must still pass.",
    },
    {
      emoji: "🏷️",
      title: "Improve types",
      prompt:
        "Find the weakest typing in the codebase and tighten it without changing runtime behaviour. Make sure the type checker passes.",
    },
  ],
};

/** Back-compat for anything still importing the old flat list. */
export const PROJECT_TEMPLATES = TEMPLATES_BY_MODE.repo;
