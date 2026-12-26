import { analyze } from "./engine";
import { parseReviews, type ImportFormat } from "./imports";
import { demoReviews } from "./sample";
import type { Analysis } from "./types";

export type ReviewAnalysisResult =
  | { format: ImportFormat; error: string | null; analysis: Analysis; loadedText?: string }
  | { failed: true };

self.onmessage = async ({ data }: MessageEvent<string | File>) => {
  try {
    const loadedText = typeof data === "string" ? undefined : await data.text();
    const parsed = parseReviews(typeof data === "string" ? data : loadedText ?? "");
    const result: ReviewAnalysisResult = {
      format: parsed.format,
      error: parsed.error,
      analysis: analyze(parsed.reviews.length ? parsed.reviews : demoReviews()),
      loadedText,
    };
    self.postMessage(result);
  } catch {
    self.postMessage({ failed: true } satisfies ReviewAnalysisResult);
  }
};
