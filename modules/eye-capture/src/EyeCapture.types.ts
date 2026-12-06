export type CaptureState = "started" | "stopped" | "error";

export type CaptureStateEvent = {
  state: CaptureState;
};

export type EyeCaptureStatus = {
  active: boolean;
};

export type EyeModelStatus = {
  installed: boolean;
  sizeBytes: number;
};

export type EyeAnalysisResult =
  | {
      status: "success";
      sessionId: string;
      assetName: string;
      timeframe: string;
      marketVariant: "normal" | "otc" | "unspecified";
      direction: "BUY" | "SELL";
      confidence: number;
      analyzedAt: string;
      modelVersion: string;
      chartMatch: "matched";
    }
  | {
      status: "error";
      message: string;
    };

export type EyeCaptureModuleEvents = {
  onCaptureState: (event: CaptureStateEvent) => void;
  onAnalysisResult: (event: EyeAnalysisResult) => void;
};
