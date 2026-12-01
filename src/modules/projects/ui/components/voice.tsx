"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HeadphonesIcon, Volume2Icon, VolumeXIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { speakableText } from "@/lib/speakable";

/**
 * Voice, as a layer over every mode rather than a mode of its own.
 *
 * Speech in is the composer's existing microphone (use-speech-to-text.ts);
 * speech out is the browser's own speechSynthesis. Both run in the browser:
 * no server, no key, nothing sent anywhere by Pixe. Two settings, kept per
 * browser in localStorage (a convenience, so a failure to store them is
 * harmless):
 *
 *   read aloud   every new reply is spoken when it arrives
 *   hands-free   the microphone stays on: a pause after speaking sends the
 *                message, and listening resumes once the reply has been read
 *
 * What is read is the prose: chart and file markers, citation markers, links
 * and the "Sources" / "Checked" footer are left out - nobody wants a URL read
 * to them.
 */

export interface VoiceSettings {
  readAloud: boolean;
  handsFree: boolean;
}

const KEY = "pixe.voice";
const EVENT = "pixe-voice-settings";
/** Fired when a reply has finished being read (or was not read at all). */
export const SPOKEN_EVENT = "pixe-voice-spoken";

function load(): VoiceSettings {
  try {
    const raw = window.localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Partial<VoiceSettings>) : {};
    return { readAloud: Boolean(v.readAloud), handsFree: Boolean(v.handsFree) };
  } catch {
    return { readAloud: false, handsFree: false };
  }
}

function save(v: VoiceSettings) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // Private window or blocked storage: the setting lasts for this page only.
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: v }));
}

export function useVoiceSettings(): [VoiceSettings, (patch: Partial<VoiceSettings>) => void] {
  const [settings, setSettings] = useState<VoiceSettings>({ readAloud: false, handsFree: false });
  useEffect(() => {
    setSettings(load());
    const on = (e: Event) => setSettings((e as CustomEvent<VoiceSettings>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const update = useCallback((patch: Partial<VoiceSettings>) => {
    const next = { ...load(), ...patch };
    setSettings(next);
    save(next);
  }, []);
  return [settings, update];
}

export const speechOutSupported = () => typeof window !== "undefined" && "speechSynthesis" in window;

export { speakableText };

let current: SpeechSynthesisUtterance | null = null;

export function speak(text: string, onEnd?: () => void): void {
  if (!speechOutSupported()) {
    onEnd?.();
    return;
  }
  window.speechSynthesis.cancel();
  const said = speakableText(text);
  if (!said) {
    onEnd?.();
    return;
  }
  const u = new SpeechSynthesisUtterance(said);
  u.lang = navigator.language || "en-US";
  u.onend = u.onerror = () => {
    if (current === u) current = null;
    onEnd?.();
  };
  current = u;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking(): void {
  if (speechOutSupported()) window.speechSynthesis.cancel();
  current = null;
}

/** Per-message "read this aloud". */
export function ReadAloudButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  const [supported, setSupported] = useState(false);
  useEffect(() => setSupported(speechOutSupported()), []);
  if (!supported || !speakableText(text)) return null;
  return (
    <button
      type="button"
      onClick={() => {
        if (speaking) {
          stopSpeaking();
          setSpeaking(false);
        } else {
          setSpeaking(true);
          speak(text, () => setSpeaking(false));
        }
      }}
      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      aria-label={speaking ? "Stop reading" : "Read aloud"}
      title={speaking ? "Stop reading" : "Read aloud"}
    >
      {speaking ? <VolumeXIcon className="size-3.5" /> : <Volume2Icon className="size-3.5" />}
      {speaking ? "Stop" : "Read"}
    </button>
  );
}

/**
 * Reads each new reply when "read aloud" is on, and announces when it is done
 * so hands-free listening can resume. Only replies that arrive while the page
 * is open - never the history on load.
 */
export function useAutoReadReplies(messages: { id: string; role: string; type: string; content: string }[]) {
  const [settings] = useVoiceSettings();
  const lastSeen = useRef<string | null>(null);
  useEffect(() => {
    const last = [...messages].reverse().find((m) => m.role === "ASSISTANT");
    if (!last) return;
    if (lastSeen.current === null) {
      lastSeen.current = last.id;
      return;
    }
    if (last.id === lastSeen.current) return;
    lastSeen.current = last.id;
    const done = () => window.dispatchEvent(new Event(SPOKEN_EVENT));
    if (settings.readAloud && last.type !== "ERROR") speak(last.content, done);
    else done();
  }, [messages, settings.readAloud]);
}

/**
 * Hands-free: listen, send after a pause, wait for the reply to be read,
 * listen again. Driven by the composer's own speech hook and submit.
 */
export function useHandsFree(opts: {
  enabled: boolean;
  supported: boolean;
  listening: boolean;
  value: string;
  start: () => void;
  stop: () => void;
  submit: () => void;
  busy: boolean;
  pauseMs?: number;
}) {
  const { enabled, supported, listening, value, start, stop, submit, busy } = opts;
  const waitingForReply = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Start listening when switched on, and whenever we are idle and not waiting.
  useEffect(() => {
    if (enabled && supported && !listening && !busy && !waitingForReply.current) start();
    if (!enabled && listening) stop();
  }, [enabled, supported, listening, busy, start, stop]);

  // A pause after speaking sends the message.
  useEffect(() => {
    if (!enabled || !listening) return;
    if (timer.current) clearTimeout(timer.current);
    if (!value.trim()) return;
    timer.current = setTimeout(() => {
      stop();
      waitingForReply.current = true;
      submit();
    }, opts.pauseMs ?? 1_800);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [enabled, listening, value, stop, submit, opts.pauseMs]);

  // The reply has been read (or arrived, with read-aloud off): listen again.
  useEffect(() => {
    const on = () => {
      waitingForReply.current = false;
      if (enabled && supported) start();
    };
    window.addEventListener(SPOKEN_EVENT, on);
    return () => window.removeEventListener(SPOKEN_EVENT, on);
  }, [enabled, supported, start]);
}

/** The two switches, shown in the composer. */
export function VoiceToggles({ micSupported }: { micSupported: boolean }) {
  const [settings, update] = useVoiceSettings();
  const [outSupported, setOutSupported] = useState(false);
  useEffect(() => setOutSupported(speechOutSupported()), []);
  if (!outSupported && !micSupported) return null;
  return (
    <>
      {outSupported && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className={cn("size-8 rounded-full", settings.readAloud && "text-primary")}
          aria-pressed={settings.readAloud}
          aria-label={settings.readAloud ? "Stop reading replies aloud" : "Read replies aloud"}
          title={settings.readAloud ? "Replies are read aloud - click to stop" : "Read replies aloud"}
          onClick={() => {
            if (settings.readAloud) stopSpeaking();
            update({ readAloud: !settings.readAloud });
          }}
        >
          {settings.readAloud ? <Volume2Icon className="size-4" /> : <VolumeXIcon className="size-4" />}
        </Button>
      )}
      {micSupported && outSupported && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className={cn("size-8 rounded-full", settings.handsFree && "text-primary animate-pulse")}
          aria-pressed={settings.handsFree}
          aria-label={settings.handsFree ? "Turn hands-free off" : "Hands-free: talk, pause to send, hear the reply"}
          title={settings.handsFree ? "Hands-free is on - click to stop" : "Hands-free: talk, pause to send, hear the reply"}
          onClick={() => update(settings.handsFree ? { handsFree: false } : { handsFree: true, readAloud: true })}
        >
          <HeadphonesIcon className="size-4" />
        </Button>
      )}
    </>
  );
}
