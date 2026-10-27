import { Fragment } from "@/generated/client";
import { cn } from "@/lib/utils";

// SQLite stores these as plain strings (no native enums):
//   role: "USER" | "ASSISTANT"    type: "RESULT" | "ERROR" | "CANCELLED"
import { format } from "date-fns";
import { ChevronRightIcon, Code2Icon, Loader2Icon, PlayIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";

interface UserMessageProps {
    content: string;
    createdAt: Date;
}

const UserMessage = ({ content, createdAt }: UserMessageProps) => {
    return (
        // Timestamp on hover, matching the assistant's. Shown on the bubble
        // rather than beside it so it cannot widen the row.
        <div className="group flex flex-col items-end pb-6">
            <div
                className="max-w-[85%] rounded-3xl bg-muted px-4 py-2.5 text-[15px] leading-7 whitespace-pre-wrap wrap-break-words"
                title={format(createdAt, "HH:mm 'on' MMM dd, yyyy")}
            >
                {content}
            </div>
            <span className="mt-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                {format(createdAt, "HH:mm 'on' MMM dd, yyyy")}
            </span>
        </div>
    )
}

interface FragmentCardProps {
    fragment: Fragment;
    isActiveFragment: boolean;
    onFragmentClick: (fragment: Fragment) => void;
}

const FragmentCard = ({
    fragment,
    isActiveFragment,
    onFragmentClick,
}: FragmentCardProps) => {
    return (
        <button
            className={cn(
                "flex items-start text-start gap-2 border rounded-lg bg-muted w-fit p-3 hover:bg-secondary transition-colors",
                isActiveFragment &&
                "bg-primary text-primary-foreground border-primary hover:bg-primary"
            )}
            onClick={() => onFragmentClick(fragment)}
        >
            <Code2Icon className="size-4 mt-0.5"/>
            <div className="flex flex-col flex-1">
                <span className="text-sm font-medium line-clamp-1">
                    {fragment.title}
                </span>
                <span className="text-sm">Preview</span>
            </div>
            <div className="flex items-center justify-center mt-0.5">
                <ChevronRightIcon className="size-4"/>
            </div>
        </button>
    )
};

interface AssistantMessageProps {
    content: string;
    fragment: Fragment | null;
    createdAt: Date;
    isActiveFragment: boolean;
    onFragmentClick: (Fragment: Fragment) => void;
    type: string;
    /** Only a stopped run offers this. */
    onResume?: () => void;
    isResuming?: boolean;
    /** Present when this reply's change can be undone. */
    onUndo?: () => void;
    isUndoing?: boolean;
}

const AssistantMessage = ({
    content,
    fragment,
    createdAt,
    isActiveFragment,
    onFragmentClick,
    type,
    onResume,
    isResuming,
    onUndo,
    isUndoing,
}: AssistantMessageProps) => {
    const stopped = type === "CANCELLED";
    // Ran out of turns with a working site: shown like a result, with Continue.
    const partial = type === "PARTIAL";

    return (
        <div className={cn(
            "group flex flex-col pb-8",
            type === "ERROR" && "text-red-700 dark:text-red-500",
            // A stop is not a failure, so it does not get the failure colour.
            stopped && "text-muted-foreground",
        )}>
            {/*
              * No avatar and no name badge. In a two-party conversation the
              * speaker is already obvious from the alignment, and the label was
              * what made every reply read like a notification.
              */}
            <div className="flex flex-col gap-y-4 text-[15px] leading-7 whitespace-pre-wrap wrap-break-words">
                <span>{content}</span>
                {fragment && (type === "RESULT" || partial) && (
                    <div className="flex flex-wrap items-center gap-2">
                        <FragmentCard
                            fragment={fragment}
                            isActiveFragment={isActiveFragment}
                            onFragmentClick={onFragmentClick}
                        />
                        {onUndo && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={isUndoing}
                                onClick={onUndo}
                                className="gap-1.5 text-muted-foreground"
                                title="Put the site back to how it was before this change"
                            >
                                {isUndoing ? <Loader2Icon className="size-3.5 animate-spin" /> : <Undo2Icon className="size-3.5" />}
                                {isUndoing ? "Undoing…" : "Undo"}
                            </Button>
                        )}
                    </div>
                )}
                {(stopped || partial) && onResume && (
                    <div>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isResuming}
                            onClick={onResume}
                            className="gap-1.5"
                        >
                            {isResuming ? (
                                <Loader2Icon className="size-3.5 animate-spin" />
                            ) : (
                                <PlayIcon className="size-3.5" />
                            )}
                            {isResuming ? (partial ? "Continuing…" : "Resuming…") : partial ? "Continue" : "Resume"}
                        </Button>
                    </div>
                )}
            </div>
            <span className="mt-2 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                {format(createdAt, "HH:mm 'on' MMM dd, yyyy")}
            </span>
        </div>
    )
}

interface MessageCardProps {
    content: string;
    role: string
    fragment: Fragment | null;
    createdAt: Date;
    isActiveFragment: boolean;
    onFragmentClick: (fragment: Fragment) => void;
    type: string;
    onResume?: () => void;
    isResuming?: boolean;
    onUndo?: () => void;
    isUndoing?: boolean;
}

export const MessageCard = ({
    content,
    role,
    fragment,
    createdAt,
    isActiveFragment,
    onFragmentClick,
    type,
    onResume,
    isResuming,
    onUndo,
    isUndoing,
}: MessageCardProps) => {
    if (role === "ASSISTANT") {
        return (
            <AssistantMessage 
                content={content}
                fragment={fragment}
                createdAt={createdAt}
                isActiveFragment={isActiveFragment}
                onFragmentClick={onFragmentClick}
                type={type}
                onResume={onResume}
                isResuming={isResuming}
                onUndo={onUndo}
                isUndoing={isUndoing}
            />
        )
    }

    return (
        <UserMessage content={content} createdAt={createdAt} />
    );
};