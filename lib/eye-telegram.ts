import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { getApiBaseUrl } from "@/constants/oauth";
import type { EyeAnalysisResult } from "@/modules/eye-capture/src/EyeCapture.types";

const TOKEN_KEY = "cobra_eye_device_token_v1";

export type TelegramLinkStatus = "linked" | "unlinked" | "unavailable";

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
