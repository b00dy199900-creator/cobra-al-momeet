export type CaptureState = "started" | "stopped" | "error";

export type CaptureStateEvent = {
  state: CaptureState;
  reason?: string;
};

export type CaptureStatus = {
  active: boolean;
  supported: boolean;
};

export type CobraScreenCaptureEvents = {
  onCaptureState: (event: CaptureStateEvent) => void;
};
