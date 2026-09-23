import { Fragment } from "@/generated/client";
import { cn } from "@/lib/utils";

// SQLite stores these as plain strings (no native enums):
//   role: "USER" | "ASSISTANT"    type: "RESULT" | "ERROR"
import { format } from "date-fns";
import { ChevronRightIcon, Code2Icon } from "lucide-react";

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
}

const AssistantMessage = ({
    content,
    fragment,
    createdAt,
    isActiveFragment,
    onFragmentClick,
    type,
}: AssistantMessageProps) => {
    return (
        <div className={cn(
            "group flex flex-col pb-8",
            type === "ERROR" && "text-red-700 dark:text-red-500",
        )}>
            {/*
              * No avatar and no name badge. In a two-party conversation the
              * speaker is already obvious from the alignment, and the label was
              * what made every reply read like a notification.
              */}
            <div className="flex flex-col gap-y-4 text-[15px] leading-7 whitespace-pre-wrap wrap-break-words">
                <span>{content}</span>
                {fragment && type === "RESULT" && (
                    <FragmentCard
                        fragment={fragment}
                        isActiveFragment={isActiveFragment}
                        onFragmentClick={onFragmentClick}
                    />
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
}

export const MessageCard = ({
    content,
    role,
    fragment,
    createdAt,
    isActiveFragment,
    onFragmentClick,
    type,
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
            />
        )
    }

    return (
        <UserMessage content={content} createdAt={createdAt} />
    );
};