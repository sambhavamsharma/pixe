"use client";

import { z } from "zod";
import { toast } from "sonner";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import TextareaAutosize from "react-textarea-autosize";
import { ArrowUpIcon, Loader2Icon } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button"; 
import { Form, FormField } from "@/components/ui/form"
import { useRouter } from "next/navigation";
import { TEMPLATES_BY_MODE } from "../../constants";
import { useClerk } from "@clerk/nextjs";

const formSchema = z.object({
    mode: z.enum(["chat", "website", "repo"]),
    repoUrl: z.string().max(500).optional(),
    value: z.string()
        .min(1, { message: "Describe what you want" })
        .max(10000, { message: "Value is too long" }),
}).refine(
    (v) => {
        if (v.mode !== "repo") return true;
        const t = (v.repoUrl ?? "").trim();
        return t.startsWith("http") || t.startsWith("git@");
    },
    { path: ["repoUrl"], message: "Enter an https:// or git@ repository URL" },
);

export const ProjectForm = () => {
    const router = useRouter();
    const trpc = useTRPC();
    const clerk = useClerk();
    const queryClient = useQueryClient();
    const form = useForm<z.infer<typeof formSchema>> ({
        resolver: zodResolver(formSchema),
        defaultValues: {
            mode: "chat",
            repoUrl: "",
            value: "",
        }
    })

    const createProject = useMutation(trpc.projects.create.mutationOptions({
        onSuccess: (data) => {
            queryClient.invalidateQueries(
                trpc.projects.getMany.queryOptions(),
            )
            queryClient.invalidateQueries(
                trpc.usage.status.queryOptions(),
            );
            router.push(`/projects/${data.id}`);
        },
        onError: (error) => {
            toast.error(error.message);
            
            if (error.data?.code === "UNAUTHORIZED") {
                clerk.openSignIn();
            }
            if (error.data?.code === "TOO_MANY_REQUESTS") {
                router.push("/pricing");
            }
        },
    }));

    const onSubmit = async (values: z.infer<typeof formSchema>) => {
        await createProject.mutateAsync({
            mode: values.mode,
            repoUrl: values.repoUrl,
            value: values.value,
        });
    };

    const onSelect = (value: string) => {
        form.setValue("value", value, {
            shouldDirty: true,
            shouldTouch: true,
            shouldValidate: true,
        })
    }

    const mode = form.watch("mode");

    const [isFocused, setIsFocused] = useState(false);
    const showUsage = false;
    const isPending = createProject.isPending;
    const isButtonDisabled = isPending || !form.formState.isValid;

    return (
        <Form {...form}>
            <section className="space-y-6">
            <form 
                onSubmit={form.handleSubmit(onSubmit)}
                className={cn(
                    "relative border p-4 pt-1 rounded-xl bg-sidebar dark:bg-sidebar transition-all",
                    isFocused && "shadow-xs",
                )}
            >
                <div className="flex items-center gap-1 pt-3 pb-1">
                    {([
                        ["chat", "Chat"],
                        ["website", "Build a website"],
                        ["repo", "Edit a repo"],
                    ] as const).map(([value, label]) => (
                        <button
                            key={value}
                            type="button"
                            disabled={isPending}
                            onClick={() =>
                                form.setValue("mode", value, { shouldValidate: true })
                            }
                            className={cn(
                                "text-xs px-2.5 py-1 rounded-md transition-colors",
                                mode === value
                                    ? "bg-background text-foreground shadow-xs"
                                    : "text-muted-foreground hover:text-foreground",
                            )}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                {mode === "repo" && (
                    <FormField
                        control={form.control}
                        name="repoUrl"
                        render={({ field }) => (
                            <input
                                {...field}
                                disabled={isPending}
                                spellCheck={false}
                                autoComplete="off"
                                className="w-full pt-1 pb-2 bg-transparent border-none outline-none font-mono text-sm text-muted-foreground placeholder:text-muted-foreground/60"
                                placeholder="https://github.com/owner/repo"
                            />
                        )}
                    />
                )}
                <div className="border-t -mx-4" />
                <FormField
                    control={form.control}
                    name="value"
                    render={({ field }) => (
                        <TextareaAutosize
                            {...field}
                            disabled={isPending}
                            onFocus={() => setIsFocused(true)}
                            onBlur={() => setIsFocused(false)}
                            minRows={2}
                            maxRows={8}
                            className="pt-4 resize-none border-none w-full outline-none bg-transparent"
                            placeholder={
                                mode === "repo"
                                    ? "What should the agent change in this repo?"
                                    : mode === "website"
                                      ? "What would you like to build?"
                                      : "Ask me anything..."
                            }
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                    e.preventDefault();
                                    form.handleSubmit(onSubmit)(e);
                                }
                            }}
                        />
                    )}
                />
                <div className="flex gap-x-2 items-end justify-between pt-2">
                    <div className="text-[10px] text-muted-foreground font-mono">
                        <kbd className="ml-auto pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                            <span>&#8984;</span>Enter
                        </kbd>
                        &nbsp;to submit
                    </div>
                    <Button 
                        disabled={isButtonDisabled}
                        className={cn(
                            "size-8 rounded-full",
                            isButtonDisabled && "bg-muted-foreground border"
                        )}
                    >
                        {isPending ? (
                            <Loader2Icon className="size-4 animate-spin" />
                        ) : (
                            <ArrowUpIcon />
                        )}
                    </Button>
                </div>
            </form>
            <div className="flex-wrap justify-center gap-2 hidden md:flex max-w-3xl">
                {(TEMPLATES_BY_MODE[mode] ?? []).map((template) => (
                    <Button
                        key={template.title}
                        variant="outline"
                        size="sm"
                        className="bg-white dark:bg-sidebar"
                        onClick={() => onSelect(template.prompt)}
                    >
                        {template.emoji} {template.title}
                    </Button>
                ))}
            </div>
            </section>
        </Form>
    )
}