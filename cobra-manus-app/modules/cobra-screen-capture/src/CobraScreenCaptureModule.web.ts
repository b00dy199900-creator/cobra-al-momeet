import { NativeModule, registerWebModule } from "expo";
import type { CaptureStatus, CobraScreenCaptureEvents } from "./CobraScreenCapture.types";

class CobraScreenCaptureModule extends NativeModule<CobraScreenCaptureEvents> {
  async startCapture(): Promise<void> {
    throw new Error("يلزم تثبيت نسخة Android Development Build لتفعيل مشاركة الشاشة.");
  }

  async stopCapture(): Promise<void> {
    return;
  }

  async getStatus(): Promise<CaptureStatus> {
    return { active: false, supported: false };
  }
}

export default registerWebModule(CobraScreenCaptureModule, "CobraScreenCapture");
