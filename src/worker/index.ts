/*
 * The Pixe worker: runs builds, checks and edits from the job queue in its own
 * process, so the web server can restart without killing them.
 *
 *   npm run worker
 *
 * Environment comes from .env (the script passes --env-file), and has to be
 * in place before any module reads it at load time - see trap T12. One
 * separate worker at a time: a second one exits rather than race the first.
 */
import prisma from "@/lib/db";
import { WORKER_STALE_MS } from "@/lib/jobs";

import { startJobConsumer } from "./consumer";

async function main() {
  const other = await prisma.workerHeartbeat.findFirst({
    where: { mode: "external", heartbeatAt: { gt: new Date(Date.now() - WORKER_STALE_MS) } },
  });
  if (other && other.pid !== process.pid) {
    console.error(`[worker] another worker is already running (pid ${other.pid}); exiting.`);
    process.exit(1);
  }

  const consumer = startJobConsumer({ mode: "external" });

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal}: stopping. Jobs in progress are picked up again on the next start.`);
    await consumer.stop();
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((e) => {
  console.error("[worker] failed to start:", e);
  process.exit(1);
});
