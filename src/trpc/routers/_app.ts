import { componentsRouter } from '@/modules/components/server/procedures';
import { messagesRouter } from '@/modules/messages/server/procedures';

import { createTRPCRouter } from '../init';
import { projectsRouter } from '@/modules/projects/server/procedures';
import { qualityRouter } from '@/modules/quality/server/procedures';
import { settingsRouter } from '@/modules/settings/server/procedures';
import { tasteRouter } from '@/modules/taste/server/procedures';

export const appRouter = createTRPCRouter({
  components: componentsRouter,
  messages: messagesRouter,
  projects: projectsRouter,
  quality: qualityRouter,
  settings: settingsRouter,
  taste: tasteRouter,
});
// export type definition of API
export type AppRouter = typeof appRouter;
