import { NativeModule, requireNativeModule } from "expo";

import type {
  EyeAnalysisResult,
  EyeCaptureModuleEvents,
  EyeCaptureStatus,
  EyeModelStatus,
} from "./EyeCapture.types";

declare class EyeCaptureModule extends NativeModule<EyeCaptureModuleEvents> {
  startCapture(): Promise<void>;
  stopCapture(): Promise<void>;
  getStatus(): Promise<EyeCaptureStatus>;
  getModelStatus(): Promise<EyeModelStatus>;
  selectModelFile(): Promise<EyeModelStatus>;
  prepareAnalysis(
    assetName: string,
    timeframe: string,
    sessionId: string,
    marketVariant: "normal" | "otc" | "unspecified",
  ): Promise<void>;
}

export default requireNativeModule<EyeCaptureModule>("EyeCapture");
