---
name: shadcn-components
description: Using the pre-installed shadcn/ui components without guessing their props
agents: code-agent, qa-agent, design-agent, scaffold-agent, visual-refinement-agent, repair-agent
triggers:
  - tool: verifyApp
    result: components/ui/|Property '[^']+' does not exist on type|variant
  - tool: readFile
    args: components/ui/
---
The shadcn/ui components are already installed under components/ui/ and are imported from "@/components/ui/<name>".

- Use only the props and variants a component actually defines. Never guess. Button's variants are typically "default", "outline", "secondary", "destructive", "ghost" and "link" - there is no "primary". When unsure, read the component's source first: readFile({ "files": ["components/ui/button.tsx"] }) (the "@/" alias is for imports only, not for readFile).
- Import each component from its own file: `import { Button } from "@/components/ui/button"`. Never group-import from "@/components/ui".
- Follow each component's composition: a Dialog wraps DialogTrigger and DialogContent; a Select wraps SelectTrigger, SelectValue, SelectContent and SelectItem; a Card wraps CardHeader, CardTitle, CardContent.
- `cn` comes from "@/lib/utils" - never from "@/components/ui/utils", which does not exist.
- Never create files under app/components/ui/: that folder would hold copies of components that already exist. Put your own components in app/ with names of their own.
