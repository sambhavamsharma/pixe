import { ProjectView } from "@/modules/projects/ui/views/project-view";

import { getQueryClient, trpc } from "@/trpc/server";

import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { ErrorBoundary } from "react-error-boundary";
import { Suspense } from "react";

interface Props {
    params: Promise<{
        projectId: string;
    }>;
    searchParams: Promise<{ tab?: string; revision?: string }>;
}

const Page = async ({ params, searchParams }: Props) => {
    const { projectId } = await params;
    const { tab, revision } = await searchParams;
    const parsedRevision = typeof revision === "string" && /^\d+$/.test(revision) ? Number(revision) : NaN;

    const queryClient = getQueryClient();
    void queryClient.prefetchQuery(
        trpc.messages.getMany.queryOptions({ projectId })
    );
    void queryClient.prefetchQuery(
        trpc.projects.getOne.queryOptions({ id: projectId })
    );

    return (
        <HydrationBoundary state={dehydrate(queryClient)}>
            <ErrorBoundary fallback={<p>Error!</p>}>
                <Suspense fallback={<p>Loading...</p>}>
                    <ProjectView key={`${projectId}:${tab ?? ""}:${revision ?? ""}`} projectId={projectId}
                        openHistory={tab === "history"}
                        revision={Number.isSafeInteger(parsedRevision) && parsedRevision <= 2147483647 ? parsedRevision : undefined}
                    />
                </Suspense>
            </ErrorBoundary>
        </HydrationBoundary>
    );
};

export default Page;
