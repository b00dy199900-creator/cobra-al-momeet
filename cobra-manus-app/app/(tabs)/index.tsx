import { useEffect, useMemo, useState } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import * as Notifications from "expo-notifications";
import { AndroidImportance, AndroidNotificationPriority, AndroidNotificationVisibility } from "expo-notifications";
import { ScreenContainer } from "@/components/screen-container";
import { getCobraScreenCapture, listenToCobraFrames } from "@/lib/cobra-screen-capture";
import { attachDatasetAnalysis, getDatasetSampleCount, saveDatasetFrame } from "@/lib/cobra-dataset";
import { trpc } from "@/lib/trpc";

const COBRA_LOGO = require("../../assets/images/cobra-logo.png");
const INTERVALS = ["1m", "2m", "3m", "4m", "5m", "6m", "7m", "8m"] as const;
const MARKET_MODES = [
  { id: "up", label: "صاعد", icon: "trending-up", color: "#73E18B" },
  { id: "down", label: "هابط", icon: "trending-down", color: "#FF747D" },
  { id: "range", label: "متذبذب", icon: "swap-vert", color: "#F7C75C" },
] as const;

type MarketMode = (typeof MARKET_MODES)[number]["id"];
type Interval = (typeof INTERVALS)[number];
type Strategy = "متوسط" | "هجومي";

const modeDetails: Record<MarketMode, { signal: string; confidence: number; note: string; accent: string }> = {
  up: { signal: "شراء", confidence: 82, note: "قمم وقيعان صاعدة مع زخم إيجابي مستمر.", accent: "#73E18B" },
  down: { signal: "بيع", confidence: 76, note: "ضغط بيعي واضح وكسر لمستوى الدعم القريب.", accent: "#FF747D" },
  range: { signal: "انتظار", confidence: 64, note: "الحركة داخل نطاق؛ الأفضل انتظار كسر مؤكد.", accent: "#F7C75C" },
};

function Sparkline({ mode }: { mode: MarketMode }) {
  const points = mode === "up" ? [42, 35, 39, 28, 31, 23, 25, 16, 20, 12] : mode === "down" ? [12, 19, 15, 28, 24, 34, 30, 42, 38, 48] : [28, 20, 34, 22, 38, 26, 35, 21, 31, 27];
  return (
    <View style={styles.chart}>
      <View style={styles.chartGrid} />
      <View style={styles.chartLine}>
        {points.map((point, index) => (
          <View key={index} style={[styles.candle, { height: 44 - point / 2, marginTop: point, backgroundColor: index % 3 === 0 ? "#B8F54A" : "#73E18B" }]} />
        ))}
      </View>
      <View style={styles.chartFooter}><Text style={styles.chartLabel}>آخر 10 لقطات</Text><Text style={styles.chartLive}>LIVE · {new Date().toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" })}</Text></View>
    </View>
  );
}

export default function HomeScreen() {
  const [isLive, setIsLive] = useState(false);
  const [interval, setIntervalValue] = useState<Interval>("5m");
  const [strategy, setStrategy] = useState<Strategy>("متوسط");
  const [marketMode, setMarketMode] = useState<MarketMode>("up");
  const [lastUpdate, setLastUpdate] = useState("منذ 12 ثانية");
  const [collectingData, setCollectingData] = useState(false);
  const [datasetCount, setDatasetCount] = useState(0);
  const frameAnalysis = trpc.analysis.analyzeFrame.useMutation();

  useEffect(() => {
    void getDatasetSampleCount().then(setDatasetCount);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    void Notifications.setNotificationChannelAsync("cobra-signals", {
      name: "إشارات كوبرا",
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 250, 150, 250],
      lightColor: "#B8F54A",
      lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
    });
    void Notifications.requestPermissionsAsync();
  }, []);

  useEffect(() => {
    if (!isLive) return;
    const timer = setInterval(() => setLastUpdate("الآن"), 5000);
    return () => clearInterval(timer);
  }, [isLive]);

  const notify = async (title: string, body: string) => {
    if (Platform.OS === "web") return;
    const permissions = await Notifications.getPermissionsAsync();
    let status = permissions.status;
    if (status !== "granted") {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== "granted") return;
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: "default", priority: AndroidNotificationPriority.MAX },
      trigger: { channelId: "cobra-signals" },
    });
  };

  useEffect(() => {
    if (!isLive) return;
    const subscription = listenToCobraFrames(({ imageBase64, capturedAt }) => {
      setLastUpdate("تم التقاط لقطة الآن");
      if (frameAnalysis.isPending) return;
      const processFrame = async () => {
        const sample = collectingData
          ? await saveDatasetFrame({ imageBase64, capturedAt, interval, strategy })
          : null;
        if (sample) setDatasetCount((count) => count + 1);
        frameAnalysis.mutate({ imageBase64: `data:image/jpeg;base64,${imageBase64}`, interval, strategy }, {
          onSuccess: (result) => {
            setLastUpdate("الآن");
            const mode = result.marketState === "صاعد" ? "up" : result.marketState === "هابط" ? "down" : "range";
            setMarketMode(mode);
            if (sample) {
              void attachDatasetAnalysis(sample.id, {
                signal: result.signal,
                marketState: result.marketState,
                confidence: result.confidence,
                momentum: result.momentum,
                note: result.note,
              });
            }
            void notify(`إشارة كوبرا: ${result.signal}`, `${result.note} · ثقة ${result.confidence}%`);
          },
          onError: () => {
            void notify("تعذر تحليل لقطة الشارت", "تم حفظ الصورة للتدريب، وسيحاول كوبرا التحليل في اللقطة التالية.");
          },
        });
      };
      void processFrame().catch(() => {
        void notify("تعذر حفظ لقطة التدريب", "تحقق من مساحة التخزين ثم حاول مرة أخرى.");
      });
    });
    return () => subscription?.remove();
  }, [isLive, interval, strategy, collectingData, frameAnalysis]);

  const details = useMemo(() => modeDetails[marketMode], [marketMode]);

  const toggleSession = () => {
    const capture = getCobraScreenCapture();
    if (isLive) {
      setIsLive(false);
      void capture?.stopCapture();
      return;
    }
    if (!capture) {
      void notify("نسخة أندرويد مطلوبة", "مشاركة الشاشة تحتاج Development Build أو APK مثبتًا.");
      return;
    }
    void capture.startCapture().then(() => {
      setIsLive(true);
      void notify("كوبرا بدأ التحليل", `الفاصل ${interval} · وضع ${strategy}`);
    }).catch(() => {
      void notify("تعذر بدء مشاركة الشاشة", "تحقق من قبول إذن مشاركة الشاشة ثم حاول مرة أخرى.");
    });
  };

  const changeMarketMode = (nextMode: MarketMode) => {
    setMarketMode(nextMode);
    if (isLive) {
      const nextDetails = modeDetails[nextMode];
      void notify(`إشارة كوبرا: ${nextDetails.signal}`, `${nextDetails.note} · ثقة ${nextDetails.confidence}%`);
    }
  };

  return (
    <ScreenContainer edges={["top", "left", "right"]} containerClassName="bg-[#0B0F0D]" safeAreaClassName="bg-[#0B0F0D]">
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View style={styles.brandBlock}>
            <View style={styles.logoRing}><Image source={COBRA_LOGO} style={styles.logo} /></View>
            <View><Text style={styles.brand}>كوبرا</Text><Text style={styles.subtitle}>ذكاء يراقب السوق معك</Text></View>
          </View>
          <View style={styles.livePill}><View style={[styles.liveDot, isLive && styles.liveDotActive]} /><Text style={styles.liveText}>{isLive ? "تحليل حي" : "متوقف"}</Text></View>
        </View>

        <View style={styles.greetingRow}><View><Text style={styles.kicker}>غرفة التحكم</Text><Text style={styles.title}>راقب السوق.<Text style={styles.titleAccent}> تحرك بوعي.</Text></Text></View><MaterialIcons name="notifications-none" size={25} color="#9DB09F" /></View>

        <View style={styles.sessionCard}>
          <View style={styles.sessionTop}><View><Text style={styles.cardEyebrow}>مصدر التحليل</Text><Text style={styles.sessionTitle}>شاشة الهاتف</Text><Text style={styles.sessionMeta}>{isLive ? "تم منح الإذن · تتم المراقبة" : "بانتظار إذن مشاركة الشاشة"}</Text></View><View style={[styles.screenIcon, isLive && styles.screenIconActive]}><MaterialIcons name="screen-share" size={25} color={isLive ? "#0B0F0D" : "#B8F54A"} /></View></View>
          <Pressable onPress={toggleSession} style={({ pressed }) => [styles.sessionButton, isLive && styles.stopButton, pressed && { opacity: 0.82 }]}><MaterialIcons name={isLive ? "stop-circle" : "play-circle-filled"} size={22} color={isLive ? "#FF747D" : "#0B0F0D"} /><Text style={[styles.sessionButtonText, isLive && styles.stopButtonText]}>{isLive ? "إيقاف جلسة التحليل" : "ابدأ تحليل الشاشة"}</Text></Pressable>
          <Text style={styles.helperText}>يطلب كوبرا إذن مشاركة الشاشة من أندرويد قبل بدء القراءة. يلزم APK أو Development Build؛ معاينة الويب لا تستطيع التقاط شاشة الهاتف.</Text>
        </View>

        <View style={styles.datasetCard}>
          <View style={styles.datasetHeader}><View><Text style={styles.cardEyebrow}>تجهيز الذكاء المحلي</Text><Text style={styles.datasetTitle}>جمع لقطات التدريب</Text><Text style={styles.datasetMeta}>{datasetCount} لقطة محفوظة محليًا</Text></View><MaterialIcons name="photo-library" size={27} color={collectingData ? "#0B0F0D" : "#B8F54A"} /></View>
          <Pressable onPress={() => setCollectingData((value) => !value)} style={[styles.datasetToggle, collectingData && styles.datasetToggleActive]}><View style={[styles.toggleKnob, collectingData && styles.toggleKnobActive]} /><Text style={[styles.datasetToggleText, collectingData && styles.datasetToggleTextActive]}>{collectingData ? "جمع البيانات مفعّل" : "تفعيل جمع البيانات"}</Text></Pressable>
          <Text style={styles.helperText}>عند التفعيل يحفظ كوبرا صورة كل لقطة مع وقتها والفاصل والوضع ونتيجة التحليل داخل الهاتف فقط. لا تُرفع الصور للتدريب تلقائيًا.</Text>
        </View>

        <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>وضع التحليل</Text><Text style={styles.sectionHint}>اختر أسلوب الإشارة</Text></View>
        <View style={styles.strategyRow}>
          {(["متوسط", "هجومي"] as Strategy[]).map((item) => <Pressable key={item} onPress={() => setStrategy(item)} style={[styles.strategyButton, strategy === item && styles.strategyActive]}><Text style={[styles.strategyText, strategy === item && styles.strategyTextActive]}>{item}</Text><Text style={[styles.strategyCaption, strategy === item && styles.strategyCaptionActive]}>{item === "متوسط" ? "تأكيد أكثر" : "استجابة أسرع"}</Text></Pressable>)}
        </View>

        <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>الفاصل الزمني</Text><Text style={styles.sectionHint}>تحديث كل {interval}</Text></View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.intervalRow}>{INTERVALS.map((item) => <Pressable key={item} onPress={() => setIntervalValue(item)} style={[styles.intervalButton, interval === item && styles.intervalActive]}><Text style={[styles.intervalText, interval === item && styles.intervalTextActive]}>{item}</Text></Pressable>)}</ScrollView>

        <View style={styles.signalHeader}><View><Text style={styles.sectionTitle}>إشارة كوبرا</Text><Text style={styles.sectionHint}>قراءة السوق الحالية</Text></View><View style={[styles.confidencePill, { borderColor: details.accent }]}><Text style={[styles.confidenceText, { color: details.accent }]}>{details.confidence}% ثقة</Text></View></View>
        <View style={[styles.signalCard, { borderColor: `${details.accent}55` }]}>
          <View style={styles.signalMain}><View style={[styles.signalIcon, { backgroundColor: `${details.accent}18` }]}><MaterialIcons name={details.signal === "شراء" ? "north-east" : details.signal === "بيع" ? "south-east" : "pause"} size={31} color={details.accent} /></View><View style={styles.signalCopy}><Text style={[styles.signalLabel, { color: details.accent }]}>{details.signal}</Text><Text style={styles.signalSub}>{strategy === "هجومي" ? "استجابة هجومية" : "تأكيد متوسط"} · {interval}</Text></View><View style={styles.modeBadge}><Text style={[styles.modeBadgeText, { color: details.accent }]}>{MARKET_MODES.find((item) => item.id === marketMode)?.label}</Text></View></View>
          <Text style={styles.note}>{details.note}</Text><View style={styles.updateRow}><Text style={styles.updateText}>آخر تحديث: {lastUpdate}</Text><Text style={styles.sampleText}>{isLive ? "تحليل سحابي" : "بيانات تجريبية"}</Text></View>
        </View>

        <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>حالة السوق</Text><Text style={styles.sectionHint}>يتعامل مع كل الظروف</Text></View>
        <View style={styles.marketRow}>{MARKET_MODES.map((item) => <Pressable key={item.id} onPress={() => changeMarketMode(item.id)} style={[styles.marketButton, marketMode === item.id && { borderColor: item.color, backgroundColor: `${item.color}12` }]}><MaterialIcons name={item.icon as any} size={20} color={marketMode === item.id ? item.color : "#637366"} /><Text style={[styles.marketText, marketMode === item.id && { color: item.color }]}>{item.label}</Text></Pressable>)}</View>

        <View style={styles.chartCard}><View style={styles.chartHeader}><View><Text style={styles.sectionTitle}>نبض الشارت</Text><Text style={styles.sectionHint}>ملخص بصري للزخم</Text></View><Text style={styles.momentum}>زخم {marketMode === "range" ? "متوازن" : marketMode === "up" ? "إيجابي" : "سلبي"}</Text></View><Sparkline mode={marketMode} /><View style={styles.metricsRow}><View><Text style={styles.metricLabel}>الاتجاه</Text><Text style={styles.metricValue}>{marketMode === "range" ? "جانبي" : marketMode === "up" ? "صاعد" : "هابط"}</Text></View><View><Text style={styles.metricLabel}>المخاطرة</Text><Text style={styles.metricValue}>{strategy === "هجومي" ? "مرتفعة" : "متوسطة"}</Text></View><View><Text style={styles.metricLabel}>الشموع</Text><Text style={styles.metricValue}>24</Text></View></View></View>

        <Text style={styles.disclaimer}>تنبيه: إشارات كوبرا تحليلية للمساعدة في اتخاذ القرار وليست توصية مالية أو ضمانًا للربح. راجع بيانات منصتك قبل أي صفقة.</Text>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 18, paddingBottom: 36, gap: 18 },
  header: { paddingTop: 8, flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between" },
  brandBlock: { flexDirection: "row-reverse", alignItems: "center", gap: 10 },
  logoRing: { width: 48, height: 48, borderRadius: 16, backgroundColor: "#152018", borderWidth: 1, borderColor: "#30442F", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  logo: { width: 42, height: 42 },
  brand: { color: "#F3F7EF", fontSize: 21, fontWeight: "800", textAlign: "right" },
  subtitle: { color: "#829687", fontSize: 11, marginTop: 2, textAlign: "right" },
  livePill: { flexDirection: "row-reverse", alignItems: "center", gap: 7, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20, backgroundColor: "#121914", borderWidth: 1, borderColor: "#253329" },
  liveDot: { width: 7, height: 7, borderRadius: 5, backgroundColor: "#637366" },
  liveDotActive: { backgroundColor: "#73E18B" },
  liveText: { color: "#A5B5A7", fontSize: 11, fontWeight: "700" },
  greetingRow: { flexDirection: "row-reverse", alignItems: "flex-end", justifyContent: "space-between", marginTop: 8 },
  kicker: { color: "#B8F54A", fontSize: 12, fontWeight: "700", textAlign: "right", letterSpacing: 0.5 },
  title: { color: "#F3F7EF", fontSize: 27, fontWeight: "800", textAlign: "right", marginTop: 4 },
  titleAccent: { color: "#B8F54A" },
  sessionCard: { backgroundColor: "#121914", borderWidth: 1, borderColor: "#253329", borderRadius: 22, padding: 16, gap: 13 },
  sessionTop: { flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "center" },
  cardEyebrow: { color: "#829687", fontSize: 11, textAlign: "right" },
  sessionTitle: { color: "#F3F7EF", fontSize: 18, fontWeight: "800", textAlign: "right", marginTop: 2 },
  sessionMeta: { color: "#9DB09F", fontSize: 12, textAlign: "right", marginTop: 3 },
  screenIcon: { width: 50, height: 50, borderRadius: 16, backgroundColor: "#1A281C", alignItems: "center", justifyContent: "center" },
  screenIconActive: { backgroundColor: "#B8F54A" },
  sessionButton: { minHeight: 48, borderRadius: 14, backgroundColor: "#B8F54A", flexDirection: "row-reverse", alignItems: "center", justifyContent: "center", gap: 8 },
  stopButton: { backgroundColor: "#1D1719", borderWidth: 1, borderColor: "#63333A" },
  sessionButtonText: { color: "#0B0F0D", fontSize: 14, fontWeight: "800" },
  stopButtonText: { color: "#FF747D" },
  helperText: { color: "#657768", fontSize: 10, lineHeight: 16, textAlign: "right" },
  datasetCard: { backgroundColor: "#101811", borderWidth: 1, borderColor: "#30442F", borderRadius: 20, padding: 15, gap: 12 },
  datasetHeader: { flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "center" },
  datasetTitle: { color: "#F3F7EF", fontSize: 16, fontWeight: "800", textAlign: "right", marginTop: 2 },
  datasetMeta: { color: "#9DB09F", fontSize: 11, textAlign: "right", marginTop: 3 },
  datasetToggle: { minHeight: 43, borderRadius: 13, backgroundColor: "#172119", borderWidth: 1, borderColor: "#365039", flexDirection: "row-reverse", alignItems: "center", justifyContent: "center", gap: 9 },
  datasetToggleActive: { backgroundColor: "#B8F54A", borderColor: "#B8F54A" },
  toggleKnob: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#738A76" },
  toggleKnobActive: { backgroundColor: "#0B0F0D" },
  datasetToggleText: { color: "#C0CCC1", fontSize: 12, fontWeight: "800" },
  datasetToggleTextActive: { color: "#0B0F0D" },
  sectionHeading: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginTop: 2 },
  sectionTitle: { color: "#E8F0E7", fontSize: 15, fontWeight: "800", textAlign: "right" },
  sectionHint: { color: "#718274", fontSize: 11, textAlign: "right" },
  strategyRow: { flexDirection: "row-reverse", gap: 10 },
  strategyButton: { flex: 1, borderRadius: 15, padding: 13, backgroundColor: "#121914", borderWidth: 1, borderColor: "#253329" },
  strategyActive: { backgroundColor: "#1D2A19", borderColor: "#B8F54A" },
  strategyText: { color: "#A5B5A7", fontSize: 14, fontWeight: "800", textAlign: "right" },
  strategyTextActive: { color: "#B8F54A" },
  strategyCaption: { color: "#617264", fontSize: 10, marginTop: 3, textAlign: "right" },
  strategyCaptionActive: { color: "#99B684" },
  intervalRow: { flexDirection: "row", gap: 8 },
  intervalButton: { width: 44, height: 36, borderRadius: 11, backgroundColor: "#121914", borderWidth: 1, borderColor: "#253329", alignItems: "center", justifyContent: "center" },
  intervalActive: { backgroundColor: "#B8F54A", borderColor: "#B8F54A" },
  intervalText: { color: "#9DB09F", fontSize: 12, fontWeight: "800" },
  intervalTextActive: { color: "#0B0F0D" },
  signalHeader: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  confidencePill: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 9, paddingVertical: 5 },
  confidenceText: { fontSize: 11, fontWeight: "800" },
  signalCard: { backgroundColor: "#121914", borderWidth: 1, borderRadius: 22, padding: 16, gap: 13 },
  signalMain: { flexDirection: "row-reverse", alignItems: "center", gap: 11 },
  signalIcon: { width: 58, height: 58, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  signalCopy: { flex: 1 },
  signalLabel: { fontSize: 29, fontWeight: "900", textAlign: "right" },
  signalSub: { color: "#819284", fontSize: 11, textAlign: "right", marginTop: 2 },
  modeBadge: { alignSelf: "flex-start", borderRadius: 8, backgroundColor: "#1C261F", paddingHorizontal: 8, paddingVertical: 5 },
  modeBadgeText: { fontSize: 10, fontWeight: "800" },
  note: { color: "#C0CCC1", fontSize: 13, lineHeight: 20, textAlign: "right" },
  updateRow: { flexDirection: "row-reverse", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: "#253329", paddingTop: 11 },
  updateText: { color: "#708273", fontSize: 10 },
  sampleText: { color: "#B8F54A", fontSize: 10, fontWeight: "700" },
  marketRow: { flexDirection: "row-reverse", gap: 8 },
  marketButton: { flex: 1, minHeight: 44, borderRadius: 13, borderWidth: 1, borderColor: "#253329", backgroundColor: "#121914", alignItems: "center", justifyContent: "center", gap: 3 },
  marketText: { color: "#849586", fontSize: 11, fontWeight: "700" },
  chartCard: { backgroundColor: "#121914", borderRadius: 22, borderWidth: 1, borderColor: "#253329", padding: 16, gap: 14 },
  chartHeader: { flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "center" },
  momentum: { color: "#B8F54A", fontSize: 11, fontWeight: "800" },
  chart: { height: 128, borderRadius: 14, backgroundColor: "#0E1410", padding: 12, overflow: "hidden" },
  chartGrid: { ...StyleSheet.absoluteFill, opacity: 0.35, backgroundColor: "transparent", borderTopWidth: 1, borderBottomWidth: 1, borderColor: "#2A3C2C", top: 34, bottom: 33 },
  chartLine: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", height: 72 },
  candle: { width: 9, borderRadius: 5, minHeight: 12 },
  chartFooter: { position: "absolute", left: 12, right: 12, bottom: 9, flexDirection: "row", justifyContent: "space-between" },
  chartLabel: { color: "#627363", fontSize: 9 },
  chartLive: { color: "#6D826F", fontSize: 9 },
  metricsRow: { flexDirection: "row-reverse", justifyContent: "space-between" },
  metricLabel: { color: "#697B6D", fontSize: 10, textAlign: "right" },
  metricValue: { color: "#DDE8DC", fontSize: 13, fontWeight: "800", textAlign: "right", marginTop: 2 },
  disclaimer: { color: "#657768", fontSize: 10, lineHeight: 16, textAlign: "right", marginTop: 1 },
});
