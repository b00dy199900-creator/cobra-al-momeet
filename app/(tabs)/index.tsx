import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";

import { ScreenContainer } from "@/components/screen-container";
import EyeCaptureModule from "@/modules/eye-capture/src/EyeCaptureModule";
import type { EyeAnalysisResult, EyeModelStatus } from "@/modules/eye-capture/src/EyeCapture.types";
import { getApiBaseUrl } from "@/constants/oauth";
import {
  acknowledgeEyeControlCommand,
  deliverEyeSummary,
  getEyeControlCommand,
  getEyeTelegramLinkStatus,
  pairEyeWithTelegram,
  sendEyeControlHeartbeat,
  unlinkEyeFromTelegram,
  type TelegramLinkStatus,
} from "@/lib/eye-telegram";

const colors = {
  background: "#07111F",
  panel: "#0D1B2A",
  panelRaised: "#122438",
  border: "#1B3147",
  text: "#F4F8FC",
  muted: "#9DB0C2",
  faint: "#71859A",
  accent: "#39D6C4",
  accentDim: "#123B42",
  amber: "#E9B96E",
  green: "#6DD6A4",
  red: "#F18888",
};

type CaptureUiState = "idle" | "starting" | "capturing" | "stopping" | "error";
type ApiState = "checking" | "online" | "unavailable" | "unconfigured";
type MarketVariantChoice = "normal" | "otc" | "unspecified";

function createAnalysisSessionId(): string {
  const randomPart = Array.from({ length: 16 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
  return `eye-${Date.now().toString(36)}-${randomPart}`;
}

async function checkApiHealth(): Promise<ApiState> {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) return "unconfigured";

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    if (!response.ok) return "unavailable";
    const payload = (await response.json()) as { ok?: boolean };
    return payload.ok === true ? "online" : "unavailable";
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timeout);
  }
}

export default function HomeScreen() {
  const [captureState, setCaptureState] = useState<CaptureUiState>("idle");
  const [apiState, setApiState] = useState<ApiState>("checking");
  const [refreshing, setRefreshing] = useState(false);
  const [modelStatus, setModelStatus] = useState<EyeModelStatus | null>(null);
  const [assetName, setAssetName] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const [analysisArmed, setAnalysisArmed] = useState(false);
  const [lastAnalysis, setLastAnalysis] = useState<EyeAnalysisResult | null>(null);
  const [marketVariant, setMarketVariant] = useState<MarketVariantChoice>("unspecified");
  const [telegramLinkStatus, setTelegramLinkStatus] = useState<TelegramLinkStatus>("unavailable");
  const [pairingCode, setPairingCode] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliveryState, setDeliveryState] = useState<"idle" | "sent" | "failed">("idle");
  const [deliveryMessage, setDeliveryMessage] = useState("");

  const refreshStatus = useCallback(async () => {
    setRefreshing(true);
    setApiState(await checkApiHealth());
    setTelegramLinkStatus(await getEyeTelegramLinkStatus());
    try {
      setModelStatus(await EyeCaptureModule.getModelStatus());
    } catch {
      setModelStatus(null);
    }
    setRefreshing(false);
  }, []);

  useEffect(() => {
    let mounted = true;
    void checkApiHealth().then((state) => {
      if (mounted) setApiState(state);
    });
    void getEyeTelegramLinkStatus().then((state) => {
      if (mounted) setTelegramLinkStatus(state);
    });
    void EyeCaptureModule.getStatus().then(({ active }) => {
      if (mounted) setCaptureState(active ? "capturing" : "idle");
    }).catch(() => {
      if (mounted) setCaptureState("idle");
    });
    void EyeCaptureModule.getModelStatus().then((status) => {
      if (mounted) setModelStatus(status);
    }).catch(() => {
      if (mounted) setModelStatus(null);
    });

    const subscription = EyeCaptureModule.addListener("onCaptureState", ({ state }) => {
      if (state === "started") setCaptureState("capturing");
      else if (state === "stopped") {
        setCaptureState("idle");
        setAnalysisArmed(false);
      } else {
        setCaptureState("error");
        setAnalysisArmed(false);
      }
    });
    const analysisSubscription = EyeCaptureModule.addListener("onAnalysisResult", (result) => {
      setAnalysisArmed(false);
      setLastAnalysis(result);
      setDeliveryState("idle");
      setDeliveryMessage("");
      if (AppState.currentState === "active") {
        if (result.status === "success") {
          Alert.alert(
            result.direction === "BUY" ? "نتيجة العين: شراء" : "نتيجة العين: بيع",
            `الأصل: ${result.assetName}\nالفريم: ${result.timeframe}\nالثقة: ${Math.round(result.confidence * 100)}٪\nمطابقة الاسم والفريم محليًا\nالنموذج: ${result.modelVersion}`,
          );
        } else {
          Alert.alert("تعذر تحليل الشارت", result.message);
        }
      }
    });
    return () => {
      mounted = false;
      subscription.remove();
      analysisSubscription.remove();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android" || telegramLinkStatus !== "linked") return;
    let foreground = AppState.currentState === "active";
    let running = false;
    let alive = true;

    const runControlCycle = async () => {
      if (!alive || !foreground || running) return;
      running = true;
      try {
        const active = (await EyeCaptureModule.getStatus()).active;
        if (!alive || !foreground) return;
        await sendEyeControlHeartbeat(active ? "capturing" : "idle");
        const command = await getEyeControlCommand();
        if (!command) return;
        if (Date.parse(command.expiresAt) <= Date.now()) return;
        if (!alive || !foreground || Platform.OS !== "android") {
          await acknowledgeEyeControlCommand(command.id, "cancelled");
          return;
        }

        try {
          if (command.action === "start") {
            if (!(await EyeCaptureModule.getStatus()).active) {
              let permission = await Notifications.getPermissionsAsync();
              if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
              if (!permission.granted) throw new Error("يلزم السماح بالإشعارات لعرض تنبيه واضح أثناء الالتقاط.");
              await EyeCaptureModule.startCapture();
            }
            if (!alive || !foreground) {
              await EyeCaptureModule.stopCapture();
              await acknowledgeEyeControlCommand(command.id, "cancelled");
              return;
            }
            setCaptureState("capturing");
            await acknowledgeEyeControlCommand(command.id, "started");
          } else {
            if ((await EyeCaptureModule.getStatus()).active) await EyeCaptureModule.stopCapture();
            setCaptureState("idle");
            await acknowledgeEyeControlCommand(command.id, "stopped");
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "فشل تنفيذ أمر التحكم.";
          const denied = /cancel|denied|رفض|إلغاء|permission/i.test(message);
          setCaptureState(command.action === "start" ? "idle" : "error");
          await acknowledgeEyeControlCommand(command.id, denied ? "cancelled" : "failed");
          if (alive && foreground) Alert.alert("تعذر تنفيذ أمر العين", message);
        }
      } catch (error) {
        if (alive && foreground) console.warn("Eye control polling failed:", error);
      } finally {
        running = false;
      }
    };

    const appStateSubscription = AppState.addEventListener("change", (state) => {
      foreground = state === "active";
      if (foreground) void runControlCycle();
    });
    const timer = setInterval(() => void runControlCycle(), 4_500);
    if (foreground) void runControlCycle();
    return () => {
      alive = false;
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [telegramLinkStatus]);

  const toggleCapture = async () => {
    if (Platform.OS !== "android") {
      setCaptureState("error");
      return;
    }

    if (captureState === "capturing") {
      setCaptureState("stopping");
      try {
        await EyeCaptureModule.stopCapture();
        setCaptureState("idle");
      } catch {
        setCaptureState("error");
        Alert.alert("تعذر إيقاف الالتقاط", "أغلق جلسة مشاركة الشاشة من إشعار Android إذا لزم الأمر.");
      }
      return;
    }

    setCaptureState("starting");
    try {
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) {
        throw new Error("يلزم السماح بالإشعارات لعرض تنبيه واضح أثناء الالتقاط.");
      }
      await EyeCaptureModule.startCapture();
      setCaptureState("capturing");
    } catch (error) {
      setCaptureState("idle");
      const message = error instanceof Error ? error.message : "لم تبدأ جلسة الالتقاط.";
      Alert.alert("تعذر بدء الالتقاط", message);
    }
  };

  const selectModel = async () => {
    try {
      setModelStatus(await EyeCaptureModule.selectModelFile());
      Alert.alert("تم تجهيز النموذج", "الملف موجود الآن داخل مساحة التطبيق الخاصة على الهاتف.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذر استيراد النموذج.";
      Alert.alert("لم يكتمل استيراد النموذج", message);
    }
  };

  const pairTelegram = async () => {
    if (pairingCode.length !== 8 || pairingBusy) return;
    setPairingBusy(true);
    try {
      await pairEyeWithTelegram(pairingCode);
      setPairingCode("");
      setTelegramLinkStatus("linked");
      Alert.alert("تم ربط الهاتف", "أصبح هذا الهاتف مخولًا لإرسال ملخصات العين النصية إلى حسابك الخاص فقط.");
    } catch (error) {
      Alert.alert("تعذر ربط الهاتف", error instanceof Error ? error.message : "اطلب كودًا جديدًا من البوت.");
    } finally {
      setPairingBusy(false);
    }
  };

  const unlinkTelegram = async () => {
    try {
      await unlinkEyeFromTelegram();
      setTelegramLinkStatus("unlinked");
      setDeliveryMessage("أُلغي ربط هذا الهاتف.");
    } catch (error) {
      Alert.alert("تعذر إلغاء الربط", error instanceof Error ? error.message : "حاول مرة أخرى.");
    }
  };

  const sendLastSummary = async () => {
    if (lastAnalysis?.status !== "success" || telegramLinkStatus !== "linked" || deliveryBusy || deliveryState === "sent") return;
    setDeliveryBusy(true);
    setDeliveryMessage("");
    try {
      await deliverEyeSummary(lastAnalysis);
      setDeliveryState("sent");
      setDeliveryMessage("أُرسل الملخص النصي إلى محادثتك الخاصة في Telegram.");
    } catch (error) {
      setDeliveryState("failed");
      setDeliveryMessage(error instanceof Error ? error.message : "تعذر إرسال الملخص.");
    } finally {
      setDeliveryBusy(false);
    }
  };

  const prepareAnalysis = async () => {
    setLastAnalysis(null);
    setDeliveryState("idle");
    setDeliveryMessage("");
    try {
      await EyeCaptureModule.prepareAnalysis(assetName, timeframe, createAnalysisSessionId(), marketVariant);
      setAnalysisArmed(true);
      Alert.alert(
        "تم تجهيز الطلب",
        "ارجع لتطبيق الشارت واتركه ظاهرًا، ثم افتح إشعارات Android واضغط «تحليل الآن» بجوار إشعار العين. بعد الضغط انتظر لحظة حتى تختفي لوحة الإشعارات؛ ستُحلل لقطة واحدة محليًا.",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذر بدء التحليل المحلي.";
      setLastAnalysis({ status: "error", message });
      setAnalysisArmed(false);
      Alert.alert("تعذر تجهيز التحليل", message);
    }
  };

  const captureBusy = captureState === "starting" || captureState === "stopping";
  const captureActive = captureState === "capturing";
  const captureLabel = captureBusy
    ? captureState === "starting" ? "جارٍ طلب موافقة Android…" : "جارٍ الإيقاف…"
    : captureActive ? "إيقاف الالتقاط المحلي" : "بدء اختبار الالتقاط المحلي";

  return (
    <ScreenContainer
      containerClassName="bg-background"
      safeAreaClassName="bg-background"
      edges={["top", "left", "right"]}
    >
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View style={styles.brandMark}><Text style={styles.brandGlyph}>◉</Text></View>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>نظام تحليل السوق</Text>
            <Text style={styles.title}>كوبرا المميت</Text>
          </View>
          <View style={[styles.statusPill, captureActive && styles.statusPillActive]}>
            <View style={[styles.statusDot, captureActive && styles.statusDotActive]} />
            <Text style={styles.statusText}>{captureActive ? "التقاط محلي" : "جاهز"}</Text>
          </View>
        </View>

        <View style={styles.hero}>
          <View style={styles.heroTopline}>
            <Text style={styles.heroKicker}>العين · معالجة على الهاتف</Text>
            <View style={styles.localBadge}><Text style={styles.localBadgeText}>لا إرسال للصور</Text></View>
          </View>
          <Text style={styles.heroTitle}>تحليل محلي بطلبك فقط</Text>
          <Text style={styles.heroBody}>
            كل جلسة تتطلب موافقة Android وإشعارًا ظاهرًا. عند طلبك التحليل تُستخدم لقطة واحدة في الذاكرة داخل الهاتف؛ لا تُحفظ ولا تُرسل.
          </Text>
          <View style={styles.captureBox}>
            <View style={styles.captureIcon}><Text style={styles.captureIconText}>◎</Text></View>
            <View style={styles.captureCopy}>
              <Text style={styles.captureTitle}>
                {captureActive ? "جلسة الالتقاط نشطة على الهاتف" : modelStatus?.installed ? "النموذج المحلي جاهز" : "ملف النموذج غير مثبت"}
              </Text>
              <Text style={styles.captureDescription}>
                {captureActive
                  ? "الإطارات الأخرى تُغلق فورًا. التحليل لا يبدأ تلقائيًا."
                  : "يلزم تثبيت نموذج الرؤية المحلي قبل إصدار نتيجة."}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: captureBusy || Platform.OS !== "android", busy: captureBusy }}
            disabled={captureBusy || Platform.OS !== "android"}
            onPress={toggleCapture}
            style={({ pressed }) => [
              styles.primaryButton,
              captureActive && styles.stopButton,
              (captureBusy || Platform.OS !== "android") && styles.disabledButton,
              pressed && styles.pressed,
            ]}
          >
            {captureBusy && <ActivityIndicator size="small" color={colors.text} />}
            <Text style={styles.primaryButtonText}>{captureLabel}</Text>
          </Pressable>
          <Text style={styles.helperText}>
            لا يعمل الالتقاط في Expo Go أو معاينة الويب؛ يلزم بناء Android مخصص. موافقة Android مطلوبة لكل جلسة.
          </Text>
        </View>

        <View style={styles.statusCard}>
          <Text style={styles.sectionTitle}>نموذج الرؤية المحلي</Text>
          <Text style={styles.heroBody}>
            حجم الملف الرسمي الحالي 3.66 GB. افتح صفحة النموذج واقبل الشروط بنفسك، ثم نزّل الملف واختره من ملفات الهاتف. يلزم نحو 3.9 GB مساحة خالية؛ الأوزان لا تُرفع.
          </Text>
          <Pressable
            accessibilityRole="link"
            onPress={() => void Linking.openURL("https://huggingface.co/google/gemma-3n-E2B-it-litert-lm").catch(() => Alert.alert("تعذر فتح الصفحة", "افتح صفحة Gemma الرسمية يدويًا في المتصفح."))}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryButtonText}>فتح صفحة النموذج وشروط Gemma</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={Platform.OS !== "android"}
            onPress={() => void selectModel()}
            style={({ pressed }) => [styles.secondaryButton, Platform.OS !== "android" && styles.disabledButton, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryButtonText}>{modelStatus?.installed ? "استبدال ملف النموذج" : "اختيار ملف النموذج"}</Text>
          </Pressable>
          <Text style={styles.helperText}>
            {modelStatus?.installed ? `مثبّت محليًا · ${(modelStatus.sizeBytes / 1_000_000_000).toFixed(2)} GB` : "غير مثبت — لا يمكن إصدار تحليل قبل تثبيته"}
          </Text>
        </View>

        <View style={styles.statusCard}>
          <Text style={styles.sectionTitle}>تحليل لقطة واحدة</Text>
          <TextInput
            accessibilityLabel="الأصل المتوقع كما يظهر على الشارت"
            value={assetName}
            onChangeText={setAssetName}
            placeholder="اسم الأصل كما يظهر على الشارت"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            style={styles.input}
          />
          <TextInput
            accessibilityLabel="الفريم المتوقع كما يظهر على الشارت"
            value={timeframe}
            onChangeText={setTimeframe}
            placeholder="الفريم، مثل 1m أو 5m"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            style={styles.input}
          />
          <Text style={styles.variantLabel}>نسخة السوق — اختيار يدوي غير مؤكد</Text>
          <View style={styles.variantRow}>
            {([
              ["normal", "Normal"],
              ["otc", "OTC"],
              ["unspecified", "غير محدد"],
            ] as const).map(([value, label]) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: marketVariant === value }}
                onPress={() => setMarketVariant(value)}
                style={[styles.variantButton, marketVariant === value && styles.variantButtonSelected]}
              >
                <Text style={[styles.variantButtonText, marketVariant === value && styles.variantButtonTextSelected]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={Platform.OS !== "android" || !captureActive || !modelStatus?.installed || !assetName.trim() || !timeframe.trim()}
            onPress={() => void prepareAnalysis()}
            style={({ pressed }) => [styles.primaryButton, styles.analyzeButton, (Platform.OS !== "android" || !captureActive || !modelStatus?.installed || !assetName.trim() || !timeframe.trim()) && styles.disabledButton, pressed && styles.pressed]}
          >
            <Text style={styles.primaryButtonText}>{analysisArmed ? "تم التجهيز — ابدأ من إشعار Android" : "جهّز تحليل لقطة واحدة"}</Text>
          </Pressable>
          <Text style={styles.helperText}>لن تُلتقط شاشة هذا التطبيق عند الضغط هنا؛ الالتقاط يبدأ فقط من زر «تحليل الآن» في إشعار Android بعد فتح الشارت.</Text>
          {lastAnalysis && (
            <Text style={[styles.helperText, lastAnalysis.status === "success" ? styles.analysisSuccess : styles.analysisError]}>
              {lastAnalysis.status === "success" ? `النتيجة: ${lastAnalysis.direction} · ثقة النموذج ${Math.round(lastAnalysis.confidence * 100)}٪` : lastAnalysis.message}
            </Text>
          )}
          {lastAnalysis?.status === "success" && (
            <>
              <Pressable
                accessibilityRole="button"
                disabled={telegramLinkStatus !== "linked" || deliveryBusy || deliveryState === "sent"}
                onPress={() => void sendLastSummary()}
                style={({ pressed }) => [styles.secondaryButton, (telegramLinkStatus !== "linked" || deliveryBusy || deliveryState === "sent") && styles.disabledButton, pressed && styles.pressed]}
              >
                {deliveryBusy ? <ActivityIndicator size="small" color={colors.accent} /> : null}
                <Text style={styles.secondaryButtonText}>{deliveryState === "sent" ? "أُرسل الملخص" : "إرسال ملخص النتيجة إلى Telegram"}</Text>
              </Pressable>
              {!!deliveryMessage && <Text style={[styles.helperText, deliveryState === "failed" ? styles.analysisError : styles.analysisSuccess]}>{deliveryMessage}</Text>}
            </>
          )}
        </View>

        <View style={styles.statusCard}>
          <Text style={styles.sectionTitle}>ربط العين بحساب Telegram</Text>
          <Text style={styles.helperText}>
            التحليل المحلي لا يحتاج تسجيل دخول أو اتصالًا بالخادم. للربط، أرسل /link للبوت من محادثتك الخاصة، ثم أدخل كود المرة الواحدة هنا. يُخزن اعتماد الهاتف في SecureStore.
          </Text>
          <StatusRow
            label="حالة الهاتف"
            value={telegramLinkStatus === "linked" ? "مرتبط بحسابك الخاص" : telegramLinkStatus === "unlinked" ? "غير مرتبط" : "تعذر التحقق من الخادم"}
            tone={telegramLinkStatus === "linked" ? "green" : telegramLinkStatus === "unlinked" ? "muted" : "amber"}
          />
          {telegramLinkStatus === "linked" ? (
            <Pressable accessibilityRole="button" onPress={() => void unlinkTelegram()} style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}>
              <Text style={styles.secondaryButtonText}>إلغاء ربط هذا الهاتف</Text>
            </Pressable>
          ) : (
            <>
              <TextInput
                accessibilityLabel="كود ربط Telegram المكوّن من ثمانية أرقام"
                value={pairingCode}
                onChangeText={(value) => setPairingCode(value.replace(/\D/g, "").slice(0, 8))}
                placeholder="كود الربط · 8 أرقام"
                placeholderTextColor={colors.faint}
                keyboardType="number-pad"
                maxLength={8}
                style={styles.input}
              />
              <Pressable
                accessibilityRole="button"
                disabled={pairingCode.length !== 8 || pairingBusy}
                onPress={() => void pairTelegram()}
                style={({ pressed }) => [styles.secondaryButton, (pairingCode.length !== 8 || pairingBusy) && styles.disabledButton, pressed && styles.pressed]}
              >
                {pairingBusy ? <ActivityIndicator size="small" color={colors.accent} /> : null}
                <Text style={styles.secondaryButtonText}>ربط هذا الهاتف</Text>
              </Pressable>
            </>
          )}
          <Text style={styles.helperText}>الكود صالح 10 دقائق ويُستخدم مرة واحدة؛ نسخة السوق التي تختارها يدويًا لا تُعد إثباتًا من المنصة.</Text>
        </View>

        <View style={styles.sectionHeader}>
          <View>
            <Text style={styles.sectionTitle}>حالة المنظومة</Text>
            <Text style={styles.sectionSubtitle}>فحص الخادم منفصل عن اتصال المنصة</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => void refreshStatus()}
            disabled={refreshing}
            style={({ pressed }) => [styles.refreshButton, pressed && styles.pressed]}
          >
            {refreshing ? <ActivityIndicator size="small" color={colors.accent} /> : <Text style={styles.refreshIcon}>↻</Text>}
            <Text style={styles.refreshText}>فحص</Text>
          </Pressable>
        </View>

        <View style={styles.statusCard}>
          <StatusRow
            label="خدمة التطبيق"
            value={apiState === "online" ? "متصلة" : apiState === "checking" ? "جارٍ الفحص" : apiState === "unconfigured" ? "عنوان الخادم غير مهيأ" : "غير متاحة"}
            tone={apiState === "online" ? "green" : apiState === "unavailable" ? "amber" : "muted"}
          />
          <View style={styles.divider} />
          <StatusRow label="بيانات المنصة" value="بانتظار عينات وموصل معتمد" tone="amber" />
          <View style={styles.divider} />
          <StatusRow label="تحليل العين" value={modelStatus?.installed ? "نموذج محلي — ينتظر طلبًا صريحًا" : "النموذج المحلي غير مثبت"} tone={modelStatus?.installed ? "green" : "muted"} />
        </View>

        <View style={styles.sectionHeader}>
          <View>
            <Text style={styles.sectionTitle}>آخر الجلسات</Text>
            <Text style={styles.sectionSubtitle}>آخر نتيجة في الذاكرة فقط</Text>
          </View>
        </View>
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}><Text style={styles.emptyIconText}>⌁</Text></View>
          <Text style={styles.emptyTitle}>{lastAnalysis?.status === "success" ? `آخر نتيجة: ${lastAnalysis.direction}` : "لا توجد نتيجة ناجحة بعد"}</Text>
          <Text style={styles.emptyBody}>
            لا تُحفظ صور الشاشة أو سجلّها. أي فشل في مطابقة الشارت أو صيغة النموذج يظهر كخطأ، لا كإشارة.
          </Text>
        </View>

        <View style={styles.safetyNote}>
          <Text style={styles.safetyMark}>i</Text>
          <Text style={styles.safetyText}>
            قراءة فقط. لا أوامر تداول. إطارات الشاشة لا تُحفظ ولا تُرسل خارج الهاتف.
          </Text>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

function StatusRow({
  label,
  value,
  tone = "muted",
}: {
  label: string;
  value: string;
  tone?: "amber" | "muted" | "green";
}) {
  return (
    <View style={styles.statusRow}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowValueWrap}>
        <View style={[styles.rowDot, tone === "amber" && styles.rowDotAmber, tone === "green" && styles.rowDotGreen]} />
        <Text style={[styles.rowValue, tone === "amber" && styles.rowValueAmber, tone === "green" && styles.rowValueGreen]}>
          {value}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 36, gap: 22 },
  header: { flexDirection: "row-reverse", alignItems: "center", gap: 12 },
  brandMark: { width: 44, height: 44, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentDim, borderWidth: 1, borderColor: "#1B686A" },
  brandGlyph: { color: colors.accent, fontSize: 25, fontWeight: "700" },
  headerCopy: { flex: 1, alignItems: "flex-end", gap: 2 },
  eyebrow: { color: colors.muted, fontSize: 11, letterSpacing: 0.3 },
  title: { color: colors.text, fontSize: 18, fontWeight: "800" },
  statusPill: { flexDirection: "row-reverse", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 99, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  statusPillActive: { borderColor: "#2B775E", backgroundColor: "#112B2A" },
  statusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.amber },
  statusDotActive: { backgroundColor: colors.green },
  statusText: { color: colors.muted, fontSize: 11, fontWeight: "600" },
  hero: { padding: 18, borderRadius: 24, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, gap: 13 },
  heroTopline: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between" },
  heroKicker: { color: colors.accent, fontSize: 12, fontWeight: "700" },
  localBadge: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, backgroundColor: colors.accentDim },
  localBadgeText: { color: colors.accent, fontSize: 10, fontWeight: "700" },
  heroTitle: { color: colors.text, fontSize: 21, lineHeight: 30, fontWeight: "800", textAlign: "right" },
  heroBody: { color: colors.muted, fontSize: 13, lineHeight: 21, textAlign: "right" },
  captureBox: { flexDirection: "row-reverse", alignItems: "center", gap: 11, padding: 12, borderRadius: 16, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border },
  captureIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: "#24364A", alignItems: "center", justifyContent: "center" },
  captureIconText: { color: colors.amber, fontSize: 24, fontWeight: "600" },
  captureCopy: { flex: 1, gap: 3, alignItems: "flex-end" },
  captureTitle: { color: colors.text, fontSize: 12, fontWeight: "700", textAlign: "right" },
  captureDescription: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: "right" },
  primaryButton: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, borderRadius: 15, backgroundColor: "#1C6B67" },
  stopButton: { backgroundColor: "#7A3E40" },
  disabledButton: { opacity: 0.55 },
  pressed: { opacity: 0.8 },
  primaryButtonText: { color: colors.text, fontSize: 13, fontWeight: "800" },
  helperText: { color: colors.faint, fontSize: 10, lineHeight: 15, textAlign: "center", marginTop: -6 },
  secondaryButton: { minHeight: 46, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border },
  secondaryButtonText: { color: colors.accent, fontSize: 12, fontWeight: "800" },
  analyzeButton: { marginTop: 4 },
  input: { minHeight: 46, paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border, color: colors.text, textAlign: "right", fontSize: 13 },
  variantLabel: { color: colors.muted, fontSize: 11, fontWeight: "700", textAlign: "right" },
  variantRow: { flexDirection: "row-reverse", gap: 7 },
  variantButton: { flex: 1, minHeight: 39, alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border },
  variantButtonSelected: { backgroundColor: colors.accentDim, borderColor: colors.accent },
  variantButtonText: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  variantButtonTextSelected: { color: colors.accent },
  analysisSuccess: { color: colors.green, marginTop: 4 },
  analysisError: { color: colors.red, marginTop: 4 },
  sectionHeader: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 12 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: "800", textAlign: "right" },
  sectionSubtitle: { color: colors.faint, fontSize: 11, marginTop: 4, textAlign: "right" },
  refreshButton: { flexDirection: "row-reverse", alignItems: "center", gap: 5, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 11, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border },
  refreshIcon: { color: colors.accent, fontSize: 18, lineHeight: 19 },
  refreshText: { color: colors.accent, fontSize: 11, fontWeight: "700" },
  statusCard: { paddingHorizontal: 14, borderRadius: 18, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  statusRow: { minHeight: 53, flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowLabel: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  rowValueWrap: { flexDirection: "row-reverse", alignItems: "center", gap: 7, maxWidth: "65%" },
  rowDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: colors.faint },
  rowDotAmber: { backgroundColor: colors.amber },
  rowDotGreen: { backgroundColor: colors.green },
  rowValue: { color: colors.faint, fontSize: 10, textAlign: "right" },
  rowValueAmber: { color: colors.amber },
  rowValueGreen: { color: colors.green },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  emptyCard: { alignItems: "center", padding: 20, borderRadius: 18, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderStyle: "dashed", gap: 8 },
  emptyIcon: { width: 40, height: 40, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.panelRaised, marginBottom: 2 },
  emptyIconText: { color: colors.faint, fontSize: 25 },
  emptyTitle: { color: colors.text, fontSize: 13, fontWeight: "700" },
  emptyBody: { color: colors.faint, fontSize: 11, lineHeight: 18, textAlign: "center" },
  safetyNote: { flexDirection: "row-reverse", gap: 9, paddingHorizontal: 4, alignItems: "flex-start" },
  safetyMark: { width: 17, height: 17, borderRadius: 9, textAlign: "center", color: colors.accent, fontSize: 11, fontWeight: "800", borderWidth: 1, borderColor: "#28666A", overflow: "hidden" },
  safetyText: { flex: 1, color: colors.faint, fontSize: 10, lineHeight: 16, textAlign: "right" },
});
