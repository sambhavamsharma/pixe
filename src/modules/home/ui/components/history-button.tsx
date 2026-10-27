"use client";

import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ChatSidebar } from "@/modules/projects/ui/components/chat-sidebar";

/**
 * Past work, from the landing page.
 *
 * The list already existed inside every project, but getting to it meant
 * opening a project first. This opens the same list - websites, chats and
 * GitHub work in separate tabs, grouped by day inside each, with rename and
 * delete - in a panel from the left, where it sits in a project.
 * The trigger uses the hero's own .icon-btn so it matches the settings gear.
 */
export const HistoryButton = () => (
  <Sheet>
    <SheetTrigger asChild>
      <button type="button" className="icon-btn" aria-label="Your history" title="Your history">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      </button>
    </SheetTrigger>
    <SheetContent side="left" className="w-72 gap-0 p-0 sm:max-w-xs" aria-describedby={undefined}>
      <SheetTitle className="sr-only">Your history</SheetTitle>
      <ChatSidebar />
    </SheetContent>
  </Sheet>
);
