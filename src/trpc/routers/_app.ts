import { componentsRouter } from '@/modules/components/server/procedures';
import { editsRouter } from '@/modules/edits/server/procedures';
import { harnessRouter } from '@/modules/harness/server/procedures';
import { jobsRouter } from '@/modules/jobs/server/procedures';
import { messagesRouter } from '@/modules/messages/server/procedures';
import { operatorRouter } from '@/modules/operator/server/procedures';

import { createTRPCRouter } from '../init';
import { profilesRouter } from '@/modules/profiles/server/procedures';
import { projectsRouter } from '@/modules/projects/server/procedures';
import { publishRouter } from '@/modules/publish/server/procedures';
import { qualityRouter } from '@/modules/quality/server/procedures';
import { settingsRouter } from '@/modules/settings/server/procedures';
import { shareRouter } from '@/modules/share/server/procedures';
import { statusRouter } from '@/modules/status/server/procedures';
import { tasteRouter } from '@/modules/taste/server/procedures';

export const appRouter = createTRPCRouter({
  components: componentsRouter,
  edits: editsRouter,
  harness: harnessRouter,
  jobs: jobsRouter,
  messages: messagesRouter,
  operator: operatorRouter,
  profiles: profilesRouter,
  projects: projectsRouter,
  publish: publishRouter,
  quality: qualityRouter,
  settings: settingsRouter,
  share: shareRouter,
  status: statusRouter,
  taste: tasteRouter,
});
// export type definition of API
export type AppRouter = typeof appRouter;
