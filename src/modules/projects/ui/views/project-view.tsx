"use client";

import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from "@/components/ui/resizable";

import { MessagesContainer } from "../components/messages-container";
import { Suspense, useEffect, useRef, useState } from "react";
import { Fragment } from "@/generated/client";
import { ProjectHeader } from "../components/project-header";
import { ChangeView } from "../components/change-view";
import { ChatSidebar } from "../components/chat-sidebar";
import { PreviewView } from "../components/preview-view";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
    Code2Icon,
    EyeIcon,
    GitPullRequestIcon,
    Loader2Icon,
    PanelLeftIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FileExplorer } from "@/components/file-explorer"
import { UserControl } from "@/components/user-components";
import { SettingsDialog } from "@/modules/settings/ui/settings-dialog";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  useMutation,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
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

    const [activeFragment, setActiveFragment] = useState<Fragment | null>(null);
    const [tabState, setTabState] = useState<"diff" | "code">("diff");
    /*
     * Closed by default in every mode. Chat then opens at its wide width and
     * the build modes get the full 35/65 split; the list is one click away from
     * the top-left corner when it is actually wanted.
     */
    const [sidebarOpen, setSidebarOpen] = useState(false);

    // A resizable panel that is merely hidden with CSS still takes part in the
    // group's sizing, so on narrow screens the sidebar must not be rendered.
    const isWide = useMediaQuery("(min-width: 1024px)");
    const showSidebar = isWide && sidebarOpen;

    /*
     * Files written by the run that is happening now. A Fragment only appears
     * once the run finishes, so without this the Files tab is empty for the
     * several minutes a build takes. Polled at the same cadence as the
     * activity feed, and stops once the fragment lands.
     */
    const { data: live } = useQuery({
        ...trpc.projects.liveFiles.queryOptions({ projectId }),
        refetchInterval: activeFragment ? false : 1500,
        enabled: !isChat,
    });

    const liveFiles = live?.files ?? {};
    const fragmentFiles = activeFragment?.files as
        | Record<string, string>
        | undefined;
    // The finished fragment wins; live files fill the gap before it exists.
    const filesToShow = fragmentFiles ?? liveFiles;
    const showingLive = !fragmentFiles && Object.keys(liveFiles).length > 0;

    /*
     * The sandbox is already serving the page while the run is going - it
     * reloads as each file lands - so the preview does not have to wait for the
     * fragment that only appears when the whole run finishes.
     */
    const previewUrl = activeFragment?.sandboxUrl ?? live?.sandboxUrl ?? null;

    /*
     * Put this project's site back in the shared workspace when returning to
     * it later.
     *
     * One workspace serves every website project and each build resets it, so
     * a project finished earlier shows whatever was built last - usually the
     * Next.js starter page, which looks exactly like the work having been
     * lost. The files are in the fragment; this writes them back. The
     * procedure is a no-op when the workspace already holds this project or a
     * run is in flight, so it is safe to fire on arrival.
     */
    const restored = useRef(false);
    const restorePreview = useMutation(
        trpc.projects.restorePreview.mutationOptions({}),
    );

    useEffect(() => {
        if (restored.current || isChat || !activeFragment) return;
        restored.current = true;
        restorePreview.mutate({ projectId });
        // Only on arrival at a finished project; a rebuild claims the
        // workspace itself.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectId, isChat, Boolean(activeFragment)]);

    /**
     * The collapse toggle belongs at the top-left corner of the window, next to
     * what it collapses. It used to sit in the preview pane's header, halfway
     * across the screen from the sidebar.
     */
    const sidebarToggle = isWide ? (
        <Button
            size="icon"
            variant="ghost"
            className="flex-none"
            aria-label={sidebarOpen ? "Hide conversations" : "Show conversations"}
            onClick={() => setSidebarOpen((open) => !open)}
        >
            <PanelLeftIcon className="size-4" />
        </Button>
    ) : null;

    const conversation = (
        <>
            <div className="flex items-center gap-x-1 border-b px-2 py-1.5">
                {sidebarToggle}
                <div className="min-w-0 flex-1">
                    <ProjectHeader projectId={projectId} />
                </div>
                {isChat && (
                    <div className="flex flex-none items-center gap-x-1">
                        <SettingsDialog />
                        <UserControl />
                    </div>
                )}
            </div>
            <ErrorBoundary fallback={<p>Messages container error</p>}>
                <Suspense fallback={<p>Loading messages...</p>}>
                    <MessagesContainer
                        projectId={projectId}
                        mode={project.mode}
                        wide={isChat && !showSidebar}
                        activeFragment={activeFragment}
                        setActiveFragment={setActiveFragment}
                    />
                </Suspense>
            </ErrorBoundary>
        </>
    );

    /**
     * One shell for all three modes. The conversation list used to exist only on
     * the landing page, so switching work meant going back there first - and in
     * chat it left the whole left half of the screen empty.
     */
    const shell = (content: React.ReactNode) => (
        <div className="h-screen">
            <ResizablePanelGroup direction="horizontal" autoSaveId="pixe-shell">
                {showSidebar && (
                    <>
                        <ResizablePanel
                            id="sidebar"
                            order={1}
                            defaultSize={18}
                            minSize={12}
                            maxSize={32}
                        >
                            <ChatSidebar projectId={projectId} />
                        </ResizablePanel>
                        <ResizableHandle className="transition-colors hover:bg-primary" />
                    </>
                )}
                <ResizablePanel id="main" order={2} defaultSize={82} minSize={40}>
                    <div className="flex h-full flex-col">{content}</div>
                </ResizablePanel>
            </ResizablePanelGroup>
        </div>
    );

    if (isChat) {
        return shell(conversation);
    }

    return shell(
        <ResizablePanelGroup direction="horizontal" autoSaveId="pixe-workspace">
            <ResizablePanel
                defaultSize={35}
                minSize={20}
                className="flex flex-col min-h-0"
            >
                {conversation}
            </ResizablePanel>
            <ResizableHandle className="transition-colors hover:bg-primary" />
            <ResizablePanel defaultSize={65} minSize={40}>
                <Tabs
                    className="h-full gap-y-0"
                    defaultValue="diff"
                    value={tabState}
                    onValueChange={(value) => setTabState(value as "diff" | "code")}
                >
                    <div className="flex w-full items-center gap-x-2 border-b p-2">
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
                            <UserControl />
                        </div>
                    </div>
                    <TabsContent value="diff" className="min-h-0 flex-1">
                        {isWebsite ? (
                            previewUrl ? (
                                <PreviewView sandboxUrl={previewUrl} />
                            ) : (
                                <p className="p-4 text-sm text-muted-foreground">
                                    The preview appears once the sandbox is serving.
                                </p>
                            )
                        ) : (
                            !!activeFragment && <ChangeView data={activeFragment} />
                        )}
                    </TabsContent>
                    <TabsContent value="code" className="min-h-0 flex-1">
                        {Object.keys(filesToShow).length > 0 ? (
                            <div className="flex h-full flex-col">
                                {showingLive && (
                                    <p className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
                                        <Loader2Icon className="size-3 animate-spin" />
                                        Writing files — {Object.keys(liveFiles).length} so far
                                    </p>
                                )}
                                <div className="min-h-0 flex-1">
                                    <FileExplorer files={filesToShow} />
                                </div>
                            </div>
                        ) : (
                            <p className="p-4 text-sm text-muted-foreground">
                                No files yet. They appear here as the agent writes them.
                            </p>
                        )}
                    </TabsContent>
                </Tabs>
            </ResizablePanel>
        </ResizablePanelGroup>
    );
};
