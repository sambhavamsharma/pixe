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
    <div className="flex flex-col group pb-8">
      {/* No name badge, matching the replies themselves. */}
      <div className="flex h-6 items-center" aria-label="Pixe is thinking">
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
