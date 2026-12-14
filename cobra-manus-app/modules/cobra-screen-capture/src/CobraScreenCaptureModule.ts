import { NativeModule, requireNativeModule } from "expo";
import type { CaptureStatus, CobraScreenCaptureEvents } from "./CobraScreenCapture.types";

export type { CaptureState, CaptureStateEvent, CaptureFrameEvent, CaptureStatus } from "./CobraScreenCapture.types";

declare class CobraScreenCaptureModule extends NativeModule<CobraScreenCaptureEvents> {
  startCapture(): Promise<void>;
  stopCapture(): Promise<void>;
  getStatus(): Promise<CaptureStatus>;
}

export default requireNativeModule<CobraScreenCaptureModule>("CobraScreenCapture");
