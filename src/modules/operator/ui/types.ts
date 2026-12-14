import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";

type OperatorOutput = inferRouterOutputs<AppRouter>["operator"];
export type OperatorDetail = OperatorOutput["detail"];
export type OperatorSetup = OperatorOutput["setup"];
export type WorkItem = OperatorDetail["work"][number];
