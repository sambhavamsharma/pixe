"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from "@/components/ui/resizable";

import { MessagesContainer } from "../components/messages-container";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Fragment } from "@/generated/client";
import { ProjectHeader } from "../components/project-header";
import { ChangeView } from "../components/change-view";
import { ChatSidebar } from "../components/chat-sidebar";
import { PreviewView } from "../components/preview-view";
import { CritiquePanel } from "../components/critique-panel";
import { QualityPanel } from "@/modules/quality/ui/quality-panel";
import { TracePanel } from "@/modules/harness/ui/trace-panel";
import { TeamPanel } from "@/modules/harness/ui/team-panel";
import { HistoryPanel, RepoHistoryPanel } from "@/modules/quality/ui/history-panel";
import { SpecPanel } from "@/modules/quality/ui/spec-panel";
import { routesFromFiles } from "@/lib/routes";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
    Code2Icon,
    DatabaseIcon,
    EyeIcon,
    GitPullRequestIcon,
    HistoryIcon,
    ShieldCheckIcon,
    ActivityIcon,
    UsersIcon,
    Loader2Icon,
    PanelLeftIcon,
    LibraryIcon,
    Minimize2Icon,
    SettingsIcon,
} from "lucide-react";
import { minimizeJob, takeRestoredTab } from "@/lib/minimized-jobs";
import { askToNotify } from "@/components/job-dock";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { FileExplorer } from "@/components/file-explorer"
import { UserControl } from "@/components/user-components";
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
    openHistory?: boolean;
    revision?: number;
};

/**
 * Flat text tabs rather than a bordered segmented control, matching the mode
 * row on the landing composer so the two screens read as one product.
 */
const TAB_CLASS =
    "h-8 gap-1.5 rounded-lg px-3 text-muted-foreground border-0 shadow-none " +
    "data-[state=active]:bg-accent data-[state=active]:text-foreground " +
    "data-[state=active]:shadow-none data-[state=active]:border-0";

const SettingsLink = () => (
    <Hint text="Model settings" side="bottom">
        <Button variant="ghost" size="icon" aria-label="Model settings" asChild>
            <Link href="/settings">
                <SettingsIcon className="size-4" />
            </Link>
        </Button>
    </Hint>
);

/** Only on website projects - the memory is only fed by website builds. */
const ComponentsLink = () => (
    <Hint text="Saved components" side="bottom">
        <Button variant="ghost" size="icon" aria-label="Saved components" asChild>
            <Link href="/components">
                <LibraryIcon className="size-4" />
            </Link>
        </Button>
    </Hint>
);

export const ProjectView = ({ projectId, openHistory, revision }: Props) => {
    const trpc = useTRPC();
    const router = useRouter();
    const { data: project } = useSuspenseQuery(
        trpc.projects.getOne.queryOptions({ id: projectId })
    );
    const isWebsite = project.mode === "website";
    const isChat = project.mode === "chat";
    // Chat has no workspace pane; Team and Trace open one beside the conversation.
    const [chatPanel, setChatPanel] = useState<null | "team" | "trace">(null);

    const [activeFragment, setActiveFragment] = useState<Fragment | null>(null);
    const [tabState, setTabState] = useState<"diff" | "code" | "checks" | "history" | "spec" | "trace" | "team">(openHistory ? "history" : "diff");

    // Back from the dock: the tab it was minimised on. After mount, since the
    // server render cannot know it.
    useEffect(() => {
        const tab = takeRestoredTab(projectId);
        if (tab && !openHistory) setTabState(tab);
    }, [projectId, openHistory]);

    /*
     * Minimise: the run carries on on the server - it always did - and a card
     * in the dock (src/components/job-dock.tsx) follows it while the user goes
     * and does something else. Opening the card comes back here, on this tab.
     */
    const minimize = () => {
        // So a job that finishes while the person is in another tab can still say so.
        askToNotify();
        minimizeJob({ id: projectId, name: project.name, tab: tabState });
        router.push("/");
    };
    const minimizeButton = (
        <Hint text="Minimize - it keeps running" side="bottom">
            <Button variant="ghost" size="icon" aria-label="Minimize this job" onClick={minimize}>
                <Minimize2Icon className="size-4" />
            </Button>
        </Hint>
    );
    // Set when a repair attempt's "Diff" opens the history on a specific version.
    const [historyFocus, setHistoryFocus] = useState<{ checkpointId: string; against: string } | null>(null);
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
    /*
     * Where the project is served now wins over where a finished build was
     * served. Builds from before each project had its own port all recorded
     * localhost:3100, which nothing answers any more - the preview was blank
     * for every one of those projects even once its server was back.
     */
    const [servedAt, setServedAt] = useState<string | null>(null);
    const previewUrl = servedAt ?? activeFragment?.sandboxUrl ?? live?.sandboxUrl ?? null;

    /*
     * Derived from the files rather than stored, so it needs no migration and
     * works for projects built before the switcher existed. Uses the same
     * files the Files tab shows, so a page appears in the menu as soon as the
     * run writes it.
     */
    const routes = useMemo(() => routesFromFiles(filesToShow), [filesToShow]);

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
    const [previewKey, setPreviewKey] = useState(0);
    const [previewUnavailable, setPreviewUnavailable] = useState<string | null>(null);
    const restorePreview = useMutation(
        trpc.projects.restorePreview.mutationOptions({
            // The frame loaded while the server was down, or before the files
            // went back; it does not recover on its own.
            onSuccess: (result) => {
                if (!result.sandboxUrl) {
                    // Only worth saying when there was something to show: a
                    // project still building is served by its build instead.
                    if (activeFragment?.sandboxUrl && !live?.progress) {
                        setPreviewUnavailable(
                            "This project's preview could not be started. Open it again to retry, or check System status.",
                        );
                    }
                    return;
                }
                setPreviewUnavailable(null);
                setServedAt(result.sandboxUrl);
                setPreviewKey((key) => key + 1);
            },
            onError: () =>
                setPreviewUnavailable("This project's preview could not be started. Open it again to retry, or check System status."),
        }),
    );

    // History can be browsed offline. Only starting the Preview needs a sandbox job.
    useEffect(() => {
        if (restored.current || !isWebsite || tabState !== "diff") return;
        restored.current = true;
        restorePreview.mutate({ projectId });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectId, isWebsite, tabState]);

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
                        <Button
                            size="sm"
                            variant={chatPanel === "team" ? "secondary" : "ghost"}
                            aria-pressed={chatPanel === "team"}
                            onClick={() => setChatPanel((p) => (p === "team" ? null : "team"))}
                            className="gap-1.5"
                        >
                            <UsersIcon className="size-4" /> Team
                        </Button>
                        <Button
                            size="sm"
                            variant={chatPanel === "trace" ? "secondary" : "ghost"}
                            aria-pressed={chatPanel === "trace"}
                            onClick={() => setChatPanel((p) => (p === "trace" ? null : "trace"))}
                            className="gap-1.5"
                        >
                            <ActivityIcon className="size-4" /> Trace
                        </Button>
                        {minimizeButton}
                        <SettingsLink />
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
        if (!chatPanel) return shell(conversation);
        return shell(
            <ResizablePanelGroup direction="horizontal" autoSaveId="pixe-chat-panel">
                <ResizablePanel defaultSize={58} minSize={30} className="flex min-h-0 flex-col">
                    {conversation}
                </ResizablePanel>
                <ResizableHandle className="transition-colors hover:bg-primary" />
                <ResizablePanel defaultSize={42} minSize={25} className="min-h-0 border-l">
                    {chatPanel === "team" ? <TeamPanel projectId={projectId} /> : <TracePanel projectId={projectId} />}
                </ResizablePanel>
            </ResizablePanelGroup>,
        );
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
                    onValueChange={(value) => setTabState(value as typeof tabState)}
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
                            <TabsTrigger value="checks" className={TAB_CLASS}>
                                <ShieldCheckIcon /> <span>Checks</span>
                            </TabsTrigger>
                            <TabsTrigger value="team" className={TAB_CLASS}>
                                <UsersIcon /> <span>Team</span>
                            </TabsTrigger>
                            <TabsTrigger value="trace" className={TAB_CLASS}>
                                <ActivityIcon /> <span>Trace</span>
                            </TabsTrigger>
                            <TabsTrigger value="history" className={TAB_CLASS}>
                                <HistoryIcon /> <span>History</span>
                            </TabsTrigger>
                            {isWebsite && (
                                <TabsTrigger value="spec" className={TAB_CLASS}>
                                    <DatabaseIcon /> <span>Spec</span>
                                </TabsTrigger>
                            )}
                        </TabsList>
                        <div className="ml-auto flex items-center gap-x-2">
                            {minimizeButton}
                            {isWebsite && <ComponentsLink />}
                            <SettingsLink />
                            <UserControl />
                        </div>
                    </div>
                    <TabsContent value="diff" className="flex min-h-0 flex-1 flex-col">
                        {isWebsite ? (
                            previewUrl ? (
                                <>
                                    <div className="min-h-0 flex-1">
                                        <PreviewView
                                            key={previewKey}
                                            projectId={projectId}
                                            sandboxUrl={previewUrl}
                                            // progress, not sandboxUrl: the URL outlives the run that
                                            // recorded it, so only progress says a build is serving.
                                            starting={restorePreview.isPending && !live?.progress}
                                            unavailable={previewUnavailable}
                                            canDownload={Object.keys(filesToShow).length > 0}
                                            routes={routes}
                                        />
                                    </div>
                                    {/* Renders nothing until a review has run. */}
                                    <CritiquePanel projectId={projectId} live={!activeFragment} />
                                </>
                            ) : (
                                <p className="p-4 text-sm text-muted-foreground">
                                    The preview appears once the sandbox is serving.
                                </p>
                            )

                        ) : (
                            !!activeFragment && <ChangeView data={activeFragment} />
                        )}
                    </TabsContent>
                    <TabsContent value="checks" className="min-h-0 flex-1">
                        <QualityPanel
                            projectId={projectId}
                            actions={isWebsite}
                            onShowDiff={(checkpointId, against) => {
                                setHistoryFocus({ checkpointId, against });
                                setTabState("history");
                            }}
                        />
                    </TabsContent>
                    <TabsContent value="team" className="min-h-0 flex-1">
                        <TeamPanel projectId={projectId} />
                    </TabsContent>
                    <TabsContent value="trace" className="min-h-0 flex-1">
                        <TracePanel projectId={projectId} />
                    </TabsContent>
                    <TabsContent value="history" className="min-h-0 flex-1">
                        {isWebsite
                            ? <HistoryPanel key={historyFocus?.checkpointId ?? revision ?? "versions"} projectId={projectId} revision={revision} focus={historyFocus} />
                            : <RepoHistoryPanel projectId={projectId} onOpen={(commit) => { setActiveFragment(commit); setTabState("diff"); }} />}
                    </TabsContent>
                    {isWebsite && (
                        <TabsContent value="spec" className="min-h-0 flex-1">
                            <SpecPanel projectId={projectId} />
                        </TabsContent>
                    )}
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
