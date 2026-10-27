/**
 * Runs once when the Next.js server starts.
 *
 * Without a separate worker (PIXE_WORKER=external, `npm run worker`), the job
 * queue is consumed inside the web server itself, so `npm run dev` on its own
 * still works. The consumer steps aside whenever a separate worker is alive -
 * see src/worker/consumer.ts.
 *
 * The import sits inside the NEXT_RUNTIME check, in this exact shape: Next
 * also compiles this file for the edge runtime, and only a branch on that
 * constant lets the bundler leave the whole Node-only pipeline out of the edge
 * bundle. An early `return` did not, and the production build failed in the
 * minifier on agent-kit's OpenTelemetry code.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startInlineWorker } = await import("./instrumentation-node");
    await startInlineWorker();
  }
}
