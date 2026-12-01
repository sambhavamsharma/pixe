---
name: react19-packages
description: Choosing and installing npm packages in this React 19 sandbox
agents: code-agent, qa-agent, design-agent, scaffold-agent, visual-refinement-agent, repair-agent
triggers:
  - tool: terminal
    args: npm\s+(i|install|add)\b
  - tool: verifyApp
    result: Module not found|Can't resolve|ERESOLVE|peer dep
---
This sandbox runs React 19. Only install packages that support React 19.

- Already installed - never install these again: the shadcn/ui components and their dependencies (radix-ui, lucide-react, class-variance-authority, tailwind-merge), Tailwind CSS and its plugins, framer-motion, clsx.
- Do NOT install react-beautiful-dnd. It is deprecated, supports only React 16-18, and fails or breaks at runtime.
- For drag and drop use @dnd-kit/core (with @dnd-kit/sortable) or @hello-pangea/dnd, which support React 19.
- If the user asked for a library that does not support React 19, use the closest maintained equivalent and still build the feature. Never leave a feature unbuilt because of a library choice.
- Install with the terminal: `npm install <package> --yes`. If an install fails, do not retry it again and again: pick a compatible alternative, or build the behaviour yourself with React state and browser APIs.
- Never edit package.json or the lock file by hand.
