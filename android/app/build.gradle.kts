plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val screenAiApiBaseUrl = providers.gradleProperty("SCREENAI_API_BASE_URL")
    .orElse("https://signalai-6wojkjdh.manus.space")
    .get()
    .trim()
    .trimEnd('/')
require(Regex("^https://[A-Za-z0-9.-]+(?::[0-9]+)?(?:/.*)?$").matches(screenAiApiBaseUrl)) {
    "SCREENAI_API_BASE_URL must be an HTTPS URL"
}
val releaseStoreFilePath = providers.environmentVariable("ANDROID_RELEASE_STORE_FILE").orNull
val releaseStorePassword = providers.environmentVariable("ANDROID_RELEASE_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("ANDROID_RELEASE_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("ANDROID_RELEASE_KEY_PASSWORD").orNull
val releaseSigningConfigured = listOf(releaseStoreFilePath, releaseStorePassword, releaseKeyAlias, releaseKeyPassword)
    .all { !it.isNullOrBlank() }

android {
    namespace = "com.nabdmarket.screenai"
    compileSdk = 35
    buildFeatures { buildConfig = true }

    signingConfigs {
        if (releaseSigningConfigured) {
            create("release") {
                storeFile = file(releaseStoreFilePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    defaultConfig {
        applicationId = "com.nabdmarket.screenai"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "0.3.1"
        buildConfigField("String", "SCREENAI_API_BASE_URL", "\"$screenAiApiBaseUrl\"")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

android.buildTypes.getByName("release") {
    isMinifyEnabled = false
    if (releaseSigningConfigured) signingConfig = android.signingConfigs.getByName("release")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.fragment:fragment:1.8.5")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.20.1")
}

val verifyReleaseSigning = tasks.register("verifyReleaseSigning") {
    doLast {
        check(releaseSigningConfigured) {
            "Set ANDROID_RELEASE_STORE_FILE, ANDROID_RELEASE_STORE_PASSWORD, ANDROID_RELEASE_KEY_ALIAS, and ANDROID_RELEASE_KEY_PASSWORD to build a signed Release APK."
        }
        check(!releaseStoreFilePath.isNullOrBlank() && file(releaseStoreFilePath).isFile) {
            "ANDROID_RELEASE_STORE_FILE does not point to an existing keystore."
        }
    }
}
tasks.configureEach {
    if (name == "assembleRelease" || name == "bundleRelease") dependsOn(verifyReleaseSigning)
}
