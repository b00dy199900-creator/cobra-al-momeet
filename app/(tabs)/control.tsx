import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ScreenContainer } from "@/components/screen-container";
import { getApiBaseUrl } from "@/constants/oauth";

const colors = { bg: "#07111F", panel: "#0D1B2A", border: "#1B3147", text: "#F4F8FC", muted: "#9DB0C2", accent: "#39D6C4", red: "#F18888", green: "#6DD6A4" };
type JsonRecord = Record<string, unknown>;
type Summary = { id: string; title: string; detail: string; date: string };

async function adminRequest(path: string, init?: RequestInit): Promise<unknown> {
  const base = getApiBaseUrl();
  const url = base ? `${base}/api/eye/control/${path}` : `/api/eye/control/${path}`;
  let response: Response;
  try {
    response = await fetch(url, { ...init, credentials: "include", headers: { ...(init?.headers ?? {}), ...(init?.body ? { "content-type": "application/json" } : {}) } });
  } catch {
    throw new Error("تعذر الاتصال بالخادم؛ تحقق من الشبكة وعنوان الخدمة.");
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("يلزم تسجيل دخول مسؤول صالح لعرض لوحة التحكم.");
    throw new Error(`تعذر إكمال الطلب (HTTP ${response.status}).`);
  }
  return response.json();
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}
function firstText(source: JsonRecord | null, keys: string[]): string {
  for (const key of keys) if (typeof source?.[key] === "string" && source[key]) return source[key] as string;
  return "";
}
function extractSummaries(payload: unknown): Summary[] {
  const root = record(payload);
  const rows = Array.isArray(payload) ? payload : Array.isArray(root?.results) ? root.results : Array.isArray(root?.summaries) ? root.summaries : [];
  return rows.map((value, index) => {
    const row = record(value);
    const direction = firstText(row, ["direction", "result"]);
    const title = direction ? `النتيجة: ${direction}` : firstText(row, ["summary", "title", "status"]) || "ملخص نتيجة";
    const parts = [firstText(row, ["assetName", "asset"]), firstText(row, ["timeframe"]), firstText(row, ["confidence"])] .filter(Boolean);
    return { id: firstText(row, ["id", "sessionId"]) || String(index), title, detail: parts.join(" · "), date: firstText(row, ["createdAt", "analyzedAt", "updatedAt"]) };
  });
}

export default function ControlScreen() {
  const [status, setStatus] = useState<JsonRecord | null>(null);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [refreshedAt, setRefreshedAt] = useState(0);
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (Platform.OS !== "web" || refreshInFlight.current) return;
    refreshInFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const [devicePayload, resultsPayload] = await Promise.all([adminRequest("status"), adminRequest("results")]);
      setStatus(record(devicePayload));
      setSummaries(extractSummaries(resultsPayload));
      setRefreshedAt(Date.now());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل حالة الجهاز والملخصات.");
    } finally {
      refreshInFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const initial = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), 5_000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [refresh]);

  const sendCommand = async (action: "start" | "stop") => {
    setPending(true); setError("");
    try {
      await adminRequest("command", { method: "POST", body: JSON.stringify({ action }) });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر إرسال الأمر.");
    } finally { setPending(false); }
  };

  const device = record(status?.device) ?? status;
  const state = firstText(device, ["captureState", "state", "status"]);
  const heartbeat = firstText(device, ["lastHeartbeatAt", "heartbeatAt", "lastSeenAt"]);
  const linked = device?.linked === true || device?.isLinked === true;
  const heartbeatMs = Date.parse(heartbeat);
  const online = linked && refreshedAt > 0 && Number.isFinite(heartbeatMs) && refreshedAt - heartbeatMs < 20_000;

  return (
    <ScreenContainer containerClassName="bg-background" safeAreaClassName="bg-background" edges={["top", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.eyebrow}>لوحة تحكم العين · ويب</Text>
        <Text style={styles.title}>حالة الجهاز والملخصات</Text>
        <Text style={styles.note}>الأوامر تعمل فقط عندما يكون تطبيق Android مفتوحًا ومربوطًا. عند START سيطلب Android موافقتك المحلية على مشاركة الشاشة؛ لن نتجاوزها أو نلتقط قبلها.</Text>
        <View style={styles.card}>
          <Text style={styles.heading}>الجهاز</Text>
          <Text style={styles.label}>الارتباط: <Text style={styles.value}>{online ? "متصل والتطبيق نشط" : linked ? "مرتبط؛ افتح تطبيق Android" : "غير مربوط"}</Text></Text>
          <Text style={styles.label}>حالة الالتقاط: <Text style={styles.value}>{online ? state || "غير معروفة" : "غير محدثة؛ التطبيق غير نشط"}</Text></Text>
          <Text style={styles.label}>آخر نبضة: <Text style={styles.value}>{heartbeat || "لا توجد نبضة"}</Text></Text>
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={pending || !online} onPress={() => void sendCommand("start")} style={[styles.button, (pending || !online) && styles.disabled]}><Text style={styles.buttonText}>START</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={pending || !online} onPress={() => void sendCommand("stop")} style={[styles.button, styles.stop, (pending || !online) && styles.disabled]}><Text style={styles.buttonText}>STOP</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void refresh()} style={[styles.refresh, busy && styles.disabled]}>{busy ? <ActivityIndicator color={colors.accent} /> : <Text style={styles.refreshText}>تحديث</Text>}</Pressable>
          </View>
        </View>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <View style={styles.card}>
          <Text style={styles.heading}>آخر الملخصات</Text>
          {summaries.length ? summaries.map(item => <View key={item.id} style={styles.summary}><Text style={styles.value}>{item.title}</Text>{item.detail ? <Text style={styles.label}>{item.detail}</Text> : null}{item.date ? <Text style={styles.date}>{item.date}</Text> : null}</View>) : <Text style={styles.label}>لا توجد ملخصات متاحة.</Text>}
          <Text style={styles.privacy}>تعرض هذه الصفحة الحالة والملخصات النصية فقط؛ لا تُعرض أو تُرسل صور شاشة أو إطارات خام أو بيانات شموع أو OCR.</Text>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({ content: { flexGrow: 1, backgroundColor: colors.bg, padding: 24, gap: 16 }, eyebrow: { color: colors.accent, textAlign: "right", fontWeight: "700" }, title: { color: colors.text, textAlign: "right", fontSize: 24, fontWeight: "800" }, note: { color: colors.muted, textAlign: "right", lineHeight: 23 }, card: { padding: 18, borderRadius: 18, backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1, gap: 12 }, heading: { color: colors.text, textAlign: "right", fontSize: 17, fontWeight: "800" }, label: { color: colors.muted, textAlign: "right", lineHeight: 20 }, value: { color: colors.text, fontWeight: "700" }, actions: { flexDirection: "row-reverse", gap: 10, marginTop: 5 }, button: { flex: 1, minHeight: 46, alignItems: "center", justifyContent: "center", backgroundColor: "#1C6B67", borderRadius: 12 }, stop: { backgroundColor: "#7A3E40" }, buttonText: { color: colors.text, fontWeight: "800" }, refresh: { minWidth: 74, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 }, refreshText: { color: colors.accent, fontWeight: "700" }, disabled: { opacity: 0.55 }, error: { color: colors.red, textAlign: "right", lineHeight: 22 }, summary: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 11, gap: 4 }, date: { color: colors.muted, fontSize: 11, textAlign: "right" }, privacy: { color: colors.muted, fontSize: 11, lineHeight: 18, textAlign: "right", marginTop: 5 } });
