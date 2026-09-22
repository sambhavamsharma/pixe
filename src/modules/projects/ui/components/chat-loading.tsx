import Image from "next/image";

/**
 * Quiet "thinking" indicator for chat mode.
 *
 * The build modes use MessageLoading, whose rotating jokes suit a long
 * multi-minute run. A conversation replies in a few seconds, so anything
 * chatty there just flashes past and reads as noise — three pulsing dots say
 * "working on it" and nothing more.
 */
export const ChatLoading = () => {
  return (
    <div className="flex flex-col group px-2 pb-4">
      <div className="flex items-center gap-2 pl-2 mb-2">
        <Image
          src="/logo.svg"
          alt="Pixe"
          width={18}
          height={18}
          className="shrink-0"
        />
        <span className="text-sm font-medium">Pixe</span>
      </div>

      <div className="pl-8 flex items-center h-6" aria-label="Pixe is thinking">
        <span className="flex items-center gap-1.5">
          {[0, 150, 300].map((delay) => (
            <span
              key={delay}
              className="size-1.5 rounded-full bg-muted-foreground/60 animate-bounce"
              style={{ animationDelay: `${delay}ms`, animationDuration: "1s" }}
            />
          ))}
        </span>
        <span className="sr-only">Thinking</span>
      </div>
    </div>
  );
};
