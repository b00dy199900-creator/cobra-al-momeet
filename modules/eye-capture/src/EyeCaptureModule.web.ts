import { NativeModule, registerWebModule } from "expo";

import type { EyeCaptureModuleEvents, EyeCaptureStatus } from "./EyeCapture.types";

class EyeCaptureModule extends NativeModule<EyeCaptureModuleEvents> {
  async startCapture(): Promise<void> {
    throw new Error("EyeCapture requires an Android development build.");
  }

  async stopCapture(): Promise<void> {
    throw new Error("EyeCapture is only available on Android.");
  }

  async getStatus(): Promise<EyeCaptureStatus> {
    return { active: false };
  }
}

export default registerWebModule(EyeCaptureModule, "EyeCapture");
