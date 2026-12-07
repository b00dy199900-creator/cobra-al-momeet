import { ASSET_CATEGORIES, buildMainMenu, parseAssetCallback } from "./telegram-menu";
import { marketReadProvider } from "./market-provider";
import { AUTHORIZED_TELEGRAM_USER_ID, issueTelegramPairingCode } from "./telegram-pairing";
import type { AssetCategory, EyeResult, MarketVariant } from "./types";

const TELEGRAM_API = "https://api.telegram.org";
const ALLOWED_USER_ID = AUTHORIZED_TELEGRAM_USER_ID;
const CATEGORY_LABEL = new Map(ASSET_CATEGORIES.map((item) => [item.id, item.label]));

export function isAllowedTelegramUser(userId: number | string | undefined): boolean {
  return userId !== undefined && String(userId) === ALLOWED_USER_ID;
}

export function isAllowedTelegramContext(
  userId: number | string | undefined,
  chatType: string | undefined,
): boolean {
  return isAllowedTelegramUser(userId) && chatType === "private";
}

type TelegramUpdate = {
  update_id: number;
  message?: { from?: { id?: number }; chat?: { id?: number; type?: string }; text?: string };
  callback_query?: {
    id: string;
    from?: { id?: number };
    message?: { chat?: { id?: number; type?: string } };
    data?: string;
  };
};

let started = false;
let offset = 0;

async function callTelegram<T>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Telegram API ${method} returned HTTP ${response.status}`);
  const result = (await response.json()) as { ok?: boolean; result?: T };
  if (!result.ok || result.result === undefined) throw new Error(`Telegram API ${method} rejected the request`);
  return result.result;
}

async function sendMessage(token: string, chatId: number, text: string, replyMarkup?: unknown) {
  await callTelegram(token, "sendMessage", {
    chat_id: chatId,
    text,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    disable_web_page_preview: true,
  });
}

function marketVariantMenu(category: string) {
  return {
    inline_keyboard: [
      [{ text: "Normal / السوق العادي", callback_data: `market:${category}:normal` }],
      [{ text: "OTC", callback_data: `market:${category}:otc` }],
      [{ text: "القائمة الرئيسية", callback_data: "menu:main" }],
    ],
  };
}

async function handleUpdate(token: string, update: TelegramUpdate) {
  const message = update.message;
  const callback = update.callback_query;
  const userId = message?.from?.id ?? callback?.from?.id;
  const chatId = message?.chat?.id ?? callback?.message?.chat?.id;
  const chatType = message?.chat?.type ?? callback?.message?.chat?.type;
  if (!isAllowedTelegramContext(userId, chatType) || !chatId) {
    if (callback) await callTelegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "استخدم المحادثة الخاصة المصرح بها." });
    return;
  }

  const command = message?.text?.trim().split(/\s+/, 1)[0] ?? "";
  if (command === "/link" || command.startsWith("/link@")) {
    try {
      const code = await issueTelegramPairingCode(ALLOWED_USER_ID);
      await sendMessage(
        token,
        chatId,
        `كود ربط هاتف العين: ${code}\nصالح لمدة 10 دقائق ولمرة واحدة. أدخله داخل تطبيق كوبرا المميت فقط، ولا ترسله لأي شخص.`,
      );
    } catch {
      await sendMessage(token, chatId, "تعذر إنشاء كود الربط الآن. لم يتم تغيير أي ربط قائم؛ حاول لاحقًا.");
    }
    return;
  }
  if (command === "/start" || command.startsWith("/start@")) {
    await sendMessage(token, chatId, "أهلًا بك في كوبرا المميت. اختر قسم الأصول أو حدّث القائمة. التداول الآلي غير متاح.", buildMainMenu());
    return;
  }
  if (!callback) return;

  await callTelegram(token, "answerCallbackQuery", { callback_query_id: callback.id });
  const data = callback.data ?? "";
  if (data === "menu:main") {
    await sendMessage(token, chatId, "اختر قسمًا:", buildMainMenu());
    return;
  }
  if (data === "assets:refresh") {
    try {
      const assets = await marketReadProvider.listAssets();
      await sendMessage(token, chatId, `تم تحديث الأصول من المنصة: ${assets.length} أصلًا.`, buildMainMenu());
    } catch {
      await sendMessage(token, chatId, "تعذر تحديث الأصول: موصل المنصة للقراءة فقط غير مهيأ بعد. لم أستخدم قائمة تقديرية.", buildMainMenu());
    }
    return;
  }
  if (data.startsWith("asset:")) {
    const selection = parseAssetCallback(data);
    if (!selection) {
      await sendMessage(token, chatId, "تعذر قراءة اختيار الأصل. حدّث القائمة وحاول مرة أخرى.", buildMainMenu());
      return;
    }
    await sendMessage(
      token,
      chatId,
      `تم استلام اختيار الأصل ${selection.platformId} بنسخة ${selection.marketVariant === "normal" ? "Normal" : "OTC"}. لا يمكن بدء التحليل قبل تهيئة الفريمات الديناميكية من المنصة؛ لن أستخدم فريمات أو شموعًا افتراضية.`,
      buildMainMenu(),
    );
    return;
  }
  if (data.startsWith("category:")) {
    const category = data.slice("category:".length);
    if (category === "composites") {
      await sendMessage(token, chatId, "المؤشرات المركبة قسم مستقل، ولم يُعتمد حسابها بعد حتى تكتمل قوائم المكونات ومصادر البيانات.", buildMainMenu());
      return;
    }
    if (!CATEGORY_LABEL.has(category as AssetCategory)) return;
    await sendMessage(
      token,
      chatId,
      `اختر نسخة السوق لقسم ${CATEGORY_LABEL.get(category as AssetCategory)}:`,
      marketVariantMenu(category),
    );
    return;
  }
  if (data.startsWith("market:")) {
    const [, rawCategory, rawVariant] = data.split(":");
    if (!CATEGORY_LABEL.has(rawCategory as AssetCategory) || !["normal", "otc"].includes(rawVariant)) return;
    const variant = rawVariant as MarketVariant;
    try {
      const assets = await marketReadProvider.listAssets();
      const filtered = assets.filter((asset) => asset.category === rawCategory && asset.marketVariant === variant);
      if (filtered.length === 0) {
        await sendMessage(token, chatId, "لا توجد أصول مؤكدة في هذا القسم ونسخة السوق حتى الآن.", marketVariantMenu(rawCategory));
        return;
      }
      await sendMessage(token, chatId, "اختر الأصل كما ورد اسمه من المنصة:", {
        inline_keyboard: filtered.map((asset) => [{ text: `${asset.name} · ${asset.symbol}`, callback_data: `asset:${asset.platformId}:${variant}` }]),
      });
    } catch {
      await sendMessage(token, chatId, "تعذر جلب الأصول: موصل القراءة فقط غير مهيأ بعد. Normal وOTC لا يُستبدل أحدهما بالآخر.", marketVariantMenu(rawCategory));
    }
  }
}

export function startTelegramBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || started) return;
  started = true;
  void poll(token);
}

/** Plain text only; the market variant is explicitly labeled as user-declared, not platform-verified. */
export function buildEyeSummaryText(result: EyeResult): string {
  const marketLabel = result.marketVariant === "unspecified"
    ? "غير محددة"
    : `${result.marketVariant.toUpperCase()} — اختيار يدوي غير مثبت من بيانات المنصة`;
  return [
    "ملخص بصري محلي من العين",
    `الأصل المدخل: ${result.assetName}`,
    `الفريم المدخل: ${result.timeframe}`,
    `نسخة السوق: ${marketLabel}`,
    `النتيجة المبلّغ عنها من الجهاز: ${result.direction === "BUY" ? "شراء" : "بيع"} (${result.direction}) — غير متحقق منها خادميًا`,
    `ثقة النموذج المعلنة من الجهاز: ${Math.round(result.confidence * 100)}٪`,
    `وقت التحليل: ${result.analyzedAt}`,
    `إصدار النموذج: ${result.modelVersion}`,
    "رمز الربط يثبت حيازة الجهاز للاعتماد فقط، ولا يثبت أن النموذج نفّذ التحليل أو أن النتيجة غير معدّلة.",
    "مطابقة الرسم: تم التحقق محليًا من الاسم والفريم فقط؛ ليست مطابقة منصة أو ضمان دقة.",
    "هذا ملخص فقط؛ لا صور أو شموع خام، ولم تُنفذ أي صفقة.",
  ].join("\n");
}

/** Sends only a validated text summary to the one authorized private chat. */
export async function sendEyeSummaryToTelegram(telegramUserId: string, result: EyeResult): Promise<void> {
  if (telegramUserId !== ALLOWED_USER_ID) throw new Error("Telegram recipient is not allowed");
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram bot is not configured");
  await sendMessage(token, Number(ALLOWED_USER_ID), buildEyeSummaryText(result));
}

async function poll(token: string): Promise<void> {
  while (started) {
    try {
      const updates = await callTelegram<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: 20,
        allowed_updates: ["message", "callback_query"],
      });
      for (const update of updates) {
        try {
          await handleUpdate(token, update);
          offset = update.update_id + 1;
        } catch {
          // Leave this update unacknowledged so a transient failure can be retried.
          // Do not log message bodies, callback data, tokens, or account identifiers.
          break;
        }
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}
