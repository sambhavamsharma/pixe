"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface UseSpeechToTextOptions {
  /**
   * Fires with the merged text - whatever was already in the field, plus
   * everything transcribed so far this session, including the live interim
   * tail - every time it changes. The caller just writes it straight into
   * its own text state; no manual merging of chunks required.
   */
  onChange: (text: string) => void;
  lang?: string;
}

/**
 * Speech-to-text for a composer, via the browser's own SpeechRecognition.
 *
 * No server round trip and no API key: recognition runs in the browser
 * (Chrome and Edge ship it; Safari and Firefox don't, so `supported` is
 * false there and the caller should hide the mic button rather than show one
 * that does nothing).
 */
export function useSpeechToText({ onChange, lang }: UseSpeechToTextOptions) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  // Text already in the field when recording started, and what has been
  // finalized this session - kept outside React state since they update on
  // every partial result, far faster than a render needs to know about.
  const baseTextRef = useRef("");
  const committedRef = useRef("");

  useEffect(() => {
    setSupported(
      typeof window !== "undefined" &&
        Boolean(window.SpeechRecognition || window.webkitSpeechRecognition),
    );
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback(
    (currentText: string) => {
      if (recognitionRef.current) return;
      const Ctor =
        typeof window !== "undefined"
          ? window.SpeechRecognition || window.webkitSpeechRecognition
          : undefined;
      if (!Ctor) return;

      // A trailing space so speech doesn't run into whatever was typed.
      baseTextRef.current =
        currentText && !/\s$/.test(currentText) ? `${currentText} ` : currentText;
      committedRef.current = "";

      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang =
        lang || (typeof navigator !== "undefined" ? navigator.language : "en-US");

      recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? "";
          if (result.isFinal) {
            committedRef.current += `${text} `;
          } else {
            interim += text;
          }
        }
        onChange(baseTextRef.current + committedRef.current + interim);
      };

      // Either one ends the session - a bad mic and a normal "stopped
      // talking" timeout both leave nothing left to listen for.
      const cleanup = () => {
        recognitionRef.current = null;
        setListening(false);
      };
      recognition.onerror = cleanup;
      recognition.onend = cleanup;

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    },
    [lang, onChange],
  );

  const toggle = useCallback(
    (currentText: string) => {
      if (listening) stop();
      else start(currentText);
    },
    [listening, start, stop],
  );

  // Stop with the component, not after it - a recognizer left running past
  // unmount holds the mic open with nothing left to hand results to.
  useEffect(() => () => recognitionRef.current?.stop(), []);

  return { supported, listening, toggle, start, stop };
}
