const { withAndroidManifest } = require("@expo/config-plugins");

const SERVICE_NAME = "expo.modules.eyecapture.ScreenCaptureService";
const REQUIRED_PERMISSIONS = [
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION",
  "android.permission.POST_NOTIFICATIONS",
];

function ensurePermission(manifest, permissionName) {
  const permissions = manifest["uses-permission"] ?? [];
  const exists = permissions.some((item) => item?.$?.["android:name"] === permissionName);
  if (!exists) {
    permissions.push({ $: { "android:name": permissionName } });
  }
  manifest["uses-permission"] = permissions;
}

const withEyeCapture = (config) => withAndroidManifest(config, (modConfig) => {
  const manifest = modConfig.modResults.manifest;
  for (const permission of REQUIRED_PERMISSIONS) {
    ensurePermission(manifest, permission);
  }

  const application = manifest.application?.[0];
  if (!application) {
    throw new Error("EyeCapture requires an Android application manifest.");
  }
  const serviceEntries = application.service ?? [];
  const existing = serviceEntries.find((item) => item?.$?.["android:name"] === SERVICE_NAME);
  const attributes = {
    "android:name": SERVICE_NAME,
    "android:exported": "false",
    "android:stopWithTask": "true",
    "android:foregroundServiceType": "mediaProjection",
  };

  if (existing) {
    existing.$ = { ...existing.$, ...attributes };
  } else {
    serviceEntries.push({ $: attributes });
  }
  application.service = serviceEntries;
  return modConfig;
});

module.exports = withEyeCapture;
