import { Platform } from "react-native";
import type { CaptureStatus } from "../modules/cobra-screen-capture/src/CobraScreenCapture.types";

type CaptureModule = {
  startCapture: () => Promise<void>;
  stopCapture: () => Promise<void>;
  getStatus: () => Promise<CaptureStatus>;
  setAnalysisInterval?: (interval: string) => Promise<void>;
  addListener?: (event: string, listener: (event: never) => void) => { remove: () => void };
};

let cached: CaptureModule | null | undefined;

export function getCobraScreenCapture(): CaptureModule | null {
  if (cached !== undefined) return cached;
  if (Platform.OS === "web") {
    cached = null;
    return cached;
  }
  try {
    cached = require("../modules/cobra-screen-capture/src/CobraScreenCaptureModule").default as CaptureModule;
  } catch {
    cached = null;
  }
  return cached;
}

export function listenToCobraFrames(listener: (event: { imageBase64: string; capturedAt: string }) => void) {
  const capture = getCobraScreenCapture();
  return capture?.addListener?.("onCaptureFrame", listener);
}
