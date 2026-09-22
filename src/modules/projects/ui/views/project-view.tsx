"use client";

import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from "@/components/ui/resizable";

import { MessagesContainer } from "../components/messages-container";
import { Suspense, useState } from "react";
import { Fragment } from "@/generated/client";
import { ProjectHeader } from "../components/project-header";
import { ChangeView } from "../components/change-view";
import { PreviewView } from "../components/preview-view";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Code2Icon, CrownIcon, EyeIcon, GitPullRequestIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { CodeView } from "@/components/code-view/";
import { FileExplorer } from "@/components/file-explorer"
import { UserControl } from "@/components/user-components";
import { SettingsDialog } from "@/modules/settings/ui/settings-dialog";
import { useAuth } from "@clerk/nextjs";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import { ErrorBoundary } from "react-error-boundary";

interface Props {
    projectId: string;
};

export const ProjectView = ({ projectId }: Props) => {
    const trpc = useTRPC();
    const { data: project } = useSuspenseQuery(
        trpc.projects.getOne.queryOptions({ id: projectId })
    );
    const isWebsite = project.mode === "website";
    const isChat = project.mode === "chat";

    const { has } = useAuth();
    const hasProAccess = has?.({ plan: "pro" });
    const isFreeTier = has?.({ plan: "free_user"})

    const [activeFragment, setActiveFragment] = useState<Fragment | null>(null);
    const [tabState, setTabState] = useState<"diff" | "code">("diff");

    const conversation = (
        <>
            <ProjectHeader projectId={projectId} />
            <ErrorBoundary fallback={<p>Messages container error</p>}>
                <Suspense fallback={<p>Loading messages...</p>}>
                    <MessagesContainer
                        projectId={projectId}
                        mode={project.mode}
                        activeFragment={activeFragment}
                        setActiveFragment={setActiveFragment}
                    />
                </Suspense>
            </ErrorBoundary>
        </>
    );

    if (isChat) {
        return (
            <div className="h-screen flex flex-col">
                <div className="flex items-center justify-end gap-x-2 p-2 border-b">
                    <SettingsDialog />
                    <UserControl />
                </div>
                <div className="flex-1 min-h-0 flex flex-col mx-auto w-full max-w-3xl">
                    {conversation}
                </div>
            </div>
        );
    }

    return (
        <div className="h-screen">
            <ResizablePanelGroup direction="horizontal">
                <ResizablePanel
                    defaultSize={35}
                    minSize={20}
                    className="flex flex-col min-h-0"
                >   
                    <ProjectHeader projectId={projectId} />
                    <ErrorBoundary fallback={<p>Messages container error</p>}>
                        <Suspense fallback={<p>Loading messages...</p>}>
                            <MessagesContainer 
                                projectId={projectId} 
                                mode={project.mode}
                                activeFragment={activeFragment}
                                setActiveFragment={setActiveFragment}
                        />
                    </Suspense>
                    </ErrorBoundary>
                </ResizablePanel >
                <ResizableHandle className="hover:bg-primary transition-colors" />
                <ResizablePanel
                    defaultSize={65}
                    minSize={50}
                >
                    <Tabs
                        className="h-full gap-y-0"
                        defaultValue="diff"
                        value={tabState}
                        onValueChange={(value) => setTabState(value as "diff" | "code")}
                    >
                        <div className="w-full flex items-center p-2 border-b gap-x-2">
                            <TabsList className="h-8 p-0 border rounded-md">
                                <TabsTrigger value="diff" className="rounded-md">
                                    {isWebsite ? <EyeIcon /> : <GitPullRequestIcon />}{" "}
                                    <span>{isWebsite ? "Preview" : "Diff"}</span>
                                </TabsTrigger>
                                <TabsTrigger value="code" className="rounded-md">
                                    <Code2Icon /> <span>Files</span>
                                </TabsTrigger>
                            </TabsList>
                            <div className="ml-auto flex items-center gap-x-2">
                                <SettingsDialog />
                                {!hasProAccess && (
                                <Button asChild size="sm" variant="tertiary">
                                    <Link href="/pricing">
                                        <CrownIcon /> Upgrade
                                    </Link>
                                </Button>
                                )}
                                <UserControl />
                            </div>
                        </div>
                        <TabsContent value="diff">
                            {!!activeFragment &&
                                (isWebsite ? (
                                    <PreviewView data={activeFragment} />
                                ) : (
                                    <ChangeView data={activeFragment} />
                                ))}
                        </TabsContent>
                        <TabsContent value="code" className="min-h-0">
                            {!!activeFragment?.files && (
                                <FileExplorer 
                                    files={activeFragment.files as { [path: string]:string}}
                                />
                            )}
                        </TabsContent>
                    </Tabs>
                </ResizablePanel>
            </ResizablePanelGroup>
        </div>
    )
};