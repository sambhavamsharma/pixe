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
import { ChatSidebar } from "../components/chat-sidebar";
import { PreviewView } from "../components/preview-view";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
    Code2Icon,
    CrownIcon,
    EyeIcon,
    GitPullRequestIcon,
    PanelLeftIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";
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

/**
 * Flat text tabs rather than a bordered segmented control, matching the mode
 * row on the landing composer so the two screens read as one product.
 */
const TAB_CLASS =
    "h-8 gap-1.5 rounded-lg px-3 text-muted-foreground border-0 shadow-none " +
    "data-[state=active]:bg-accent data-[state=active]:text-foreground " +
    "data-[state=active]:shadow-none data-[state=active]:border-0";

export const ProjectView = ({ projectId }: Props) => {
    const trpc = useTRPC();
    const { data: project } = useSuspenseQuery(
        trpc.projects.getOne.queryOptions({ id: projectId })
    );
    const isWebsite = project.mode === "website";
    const isChat = project.mode === "chat";

    const { has } = useAuth();
    const hasProAccess = has?.({ plan: "pro" });

    const [activeFragment, setActiveFragment] = useState<Fragment | null>(null);
    const [tabState, setTabState] = useState<"diff" | "code">("diff");
    const [sidebarOpen, setSidebarOpen] = useState(true);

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

    const sidebarToggle = (
        <Button
            size="icon"
            variant="ghost"
            className="hidden lg:inline-flex"
            aria-label={sidebarOpen ? "Hide conversations" : "Show conversations"}
            onClick={() => setSidebarOpen((open) => !open)}
        >
            <PanelLeftIcon className="size-4" />
        </Button>
    );

    /**
     * One shell for all three modes. The conversation list used to exist only
     * on the landing page, which meant every mode had to go back there to
     * switch work - and in chat it left the whole left half of the screen empty.
     */
    const shell = (content: React.ReactNode) => (
        <div className="h-screen flex">
            {sidebarOpen && (
                // Hidden below lg, where there is no spare width to give it.
                <div className="hidden lg:flex">
                    <ChatSidebar projectId={projectId} />
                </div>
            )}
            <div className="flex-1 min-w-0 flex flex-col">{content}</div>
        </div>
    );

    if (isChat) {
        return shell(
            <>
                <div className="flex items-center gap-x-2 border-b p-2">
                    {sidebarToggle}
                    <div className="ml-auto flex items-center gap-x-2">
                        <SettingsDialog />
                        <UserControl />
                    </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col">{conversation}</div>
            </>
        );
    }

    return shell(
        <ResizablePanelGroup direction="horizontal">
            <ResizablePanel
                defaultSize={35}
                minSize={20}
                className="flex flex-col min-h-0"
            >
                {conversation}
            </ResizablePanel>
            <ResizableHandle className="hover:bg-primary transition-colors" />
            <ResizablePanel defaultSize={65} minSize={40}>
                <Tabs
                    className="h-full gap-y-0"
                    defaultValue="diff"
                    value={tabState}
                    onValueChange={(value) => setTabState(value as "diff" | "code")}
                >
                    <div className="flex w-full items-center gap-x-2 border-b p-2">
                        {sidebarToggle}
                        <TabsList className="h-8 gap-1 border-0 bg-transparent p-0 shadow-none">
                            <TabsTrigger value="diff" className={TAB_CLASS}>
                                {isWebsite ? <EyeIcon /> : <GitPullRequestIcon />}{" "}
                                <span>{isWebsite ? "Preview" : "Diff"}</span>
                            </TabsTrigger>
                            <TabsTrigger value="code" className={TAB_CLASS}>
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
                                files={activeFragment.files as { [path: string]: string }}
                            />
                        )}
                    </TabsContent>
                </Tabs>
            </ResizablePanel>
        </ResizablePanelGroup>
    );
};
