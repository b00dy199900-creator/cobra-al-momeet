const { withAndroidManifest } = require("@expo/config-plugins");

module.exports = function withCobraScreenCapture(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const permissions = manifest["uses-permission"] ?? [];
    const names = new Set(permissions.map((item) => item.$?.["android:name"]));
    for (const name of ["android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION"]) {
      if (!names.has(name)) permissions.push({ $: { "android:name": name } });
    }
    manifest["uses-permission"] = permissions;
    return mod;
  });
};
