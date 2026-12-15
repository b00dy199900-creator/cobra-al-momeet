import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";

const DATASET_DIR = `${FileSystem.documentDirectory ?? ""}cobra-dataset/`;
const INDEX_KEY = "cobra.dataset.samples.v1";

export type DatasetAnalysis = {
  signal: string;
  marketState: string;
  confidence: number;
  momentum?: string;
  note?: string;
};

export type DatasetSample = {
  id: string;
  imagePath: string;
  capturedAt: string;
  interval: string;
  strategy: string;
  source: "screen-capture";
  labelStatus: "unlabeled";
  analysis?: DatasetAnalysis;
};

async function readIndex(): Promise<DatasetSample[]> {
  const raw = await AsyncStorage.getItem(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as DatasetSample[]) : [];
  } catch {
    return [];
  }
}

async function writeIndex(samples: DatasetSample[]) {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(samples));
}

export async function getDatasetSampleCount(): Promise<number> {
  return (await readIndex()).length;
}

export async function saveDatasetFrame(input: {
  imageBase64: string;
  capturedAt: string;
  interval: string;
  strategy: string;
}): Promise<DatasetSample> {
  if (!FileSystem.documentDirectory) throw new Error("التخزين المحلي غير متاح");
  await FileSystem.makeDirectoryAsync(DATASET_DIR, { intermediates: true });

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const imagePath = `${DATASET_DIR}${id}.jpg`;
  await FileSystem.writeAsStringAsync(imagePath, input.imageBase64, {
    encoding: FileSystem.EncodingType.Base64,
  });

  const sample: DatasetSample = {
    id,
    imagePath,
    capturedAt: input.capturedAt,
    interval: input.interval,
    strategy: input.strategy,
    source: "screen-capture",
    labelStatus: "unlabeled",
  };
  const samples = await readIndex();
  samples.push(sample);
  await writeIndex(samples.slice(-1000));
  return sample;
}

export async function attachDatasetAnalysis(id: string, analysis: DatasetAnalysis): Promise<void> {
  const samples = await readIndex();
  const next = samples.map((sample) => (sample.id === id ? { ...sample, analysis } : sample));
  await writeIndex(next);
}
