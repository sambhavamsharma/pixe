/** The Node-only half of src/instrumentation.ts. */
export async function startInlineWorker() {
  if (process.env.PIXE_WORKER === "external") return;
  const { startJobConsumer } = await import("./worker/consumer");
  startJobConsumer({ mode: "inline" });
}
