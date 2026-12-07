import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { getApiBaseUrl } from "@/constants/oauth";
import type { EyeAnalysisResult } from "@/modules/eye-capture/src/EyeCapture.types";

const TOKEN_KEY = "cobra_eye_device_token_v1";

export type TelegramLinkStatus = "linked" | "unlinked" | "unavailable";

export type EyeCaptureState = "idle" | "capturing";
export type EyeControlCommand = { id: string; action: "start" | "stop"; expiresAt: string };
export type EyeCommandAckStatus = "started" | "stopped" | "cancelled" | "failed";

function apiUrl(path: string): string {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) throw new Error("عنوان خدمة التطبيق غير مهيأ.");
  return `${baseUrl}/api/eye${path}`;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

function requireAndroid(): void {
  if (Platform.OS !== "android") throw new Error("ربط العين بتليجرام متاح في تطبيق Android فقط.");
}

async function getToken(): Promise<string | null> {
  requireAndroid();
  return SecureStore.getItemAsync(TOKEN_KEY);
}

async function deviceControlRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getToken();
  if (!token) throw new Error("اربط الهاتف بحساب Telegram أولًا.");
  const response = await fetchWithTimeout(apiUrl(`/control${path}`), {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
  });
  if (response.status === 401) {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    throw new Error("انتهى ربط الهاتف أو أُلغي؛ اربطه مجددًا من Telegram.");
  }
  return response;
}

async function requireOk(response: Response, operation: string): Promise<void> {
  if (!response.ok) throw new Error(`${operation} (HTTP ${response.status}).`);
}

export async function sendEyeControlHeartbeat(captureState: EyeCaptureState): Promise<void> {
  const response = await deviceControlRequest("/heartbeat", {
    method: "POST",
    body: JSON.stringify({ captureState }),
  });
  await requireOk(response, "تعذر إرسال نبضة الجهاز");
}

export async function getEyeControlCommand(): Promise<EyeControlCommand | null> {
  const response = await deviceControlRequest("/command");
  await requireOk(response, "تعذر قراءة أوامر التحكم");
  const data = (await response.json()) as { command?: unknown };
  if (data.command == null) return null;
  if (typeof data.command !== "object") throw new Error("استجابة أمر التحكم غير صالحة.");
  const command = data.command as { id?: unknown; action?: unknown; expiresAt?: unknown };
  if (
    typeof command.id !== "string" ||
    (command.action !== "start" && command.action !== "stop") ||
    typeof command.expiresAt !== "string" ||
    Number.isNaN(Date.parse(command.expiresAt))
  ) {
    throw new Error("استجابة أمر التحكم غير صالحة.");
  }
  return { id: command.id, action: command.action, expiresAt: command.expiresAt };
}

export async function acknowledgeEyeControlCommand(id: string, status: EyeCommandAckStatus): Promise<void> {
  const response = await deviceControlRequest(`/command/${encodeURIComponent(id)}/ack`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
  await requireOk(response, "تعذر تأكيد تنفيذ الأمر");
}

export async function pairEyeWithTelegram(code: string): Promise<void> {
  requireAndroid();
  const response = await fetchWithTimeout(apiUrl("/pair"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) throw new Error("كود الربط غير صالح أو منتهي؛ اطلب كودًا جديدًا من البوت.");
  const data = (await response.json()) as { token?: unknown };
  if (typeof data.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.token)) {
    throw new Error("لم يرجع الخادم اعتماد ربط صالحًا.");
  }
  await SecureStore.setItemAsync(TOKEN_KEY, data.token, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function getEyeTelegramLinkStatus(): Promise<TelegramLinkStatus> {
  try {
    const token = await getToken();
    if (!token) return "unlinked";
    const response = await fetchWithTimeout(apiUrl("/status"), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 401) {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      return "unlinked";
    }
    if (!response.ok) return "unavailable";
    const data = (await response.json()) as { linked?: unknown };
    return data.linked === true ? "linked" : "unlinked";
  } catch {
    return "unavailable";
  }
}

export async function deliverEyeSummary(result: Extract<EyeAnalysisResult, { status: "success" }>): Promise<void> {
  const token = await getToken();
  if (!token) throw new Error("اربط الهاتف بحساب Telegram أولًا.");
  let response: Response;
  try {
    response = await fetchWithTimeout(apiUrl("/result"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(result),
    });
  } catch {
    throw new Error("لم يصل تأكيد التسليم. افحص محادثة Telegram أولًا؛ قد تكون الرسالة وصلت. لا تحاول إرسال الجلسة نفسها مجددًا لتجنب التكرار.");
  }
  if (response.status === 409) {
    throw new Error("هذا الملخص عولج من قبل؛ لن أعيد إرساله تلقائيًا لتجنب تكرار الرسالة.");
  }
  if (response.status === 401) {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    throw new Error("انتهى ربط الهاتف أو أُلغي؛ اربطه مجددًا من Telegram.");
  }
  if (!response.ok) {
    throw new Error("لم يصل تأكيد التسليم. افحص محادثة Telegram أولًا؛ قد تكون الرسالة وصلت. لا تحاول إرسال الجلسة نفسها مجددًا لتجنب التكرار. لم تُرسل صورة أو بيانات شموع.");
  }
}

export async function unlinkEyeFromTelegram(): Promise<void> {
  const token = await getToken();
  if (!token) return;
  const response = await fetchWithTimeout(apiUrl("/unlink"), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error("تعذر إلغاء الربط لدى الخادم؛ لم يُمسح الاعتماد من الهاتف.");
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}
