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

android {
    namespace = "com.nabdmarket.screenai"
    compileSdk = 35
    buildFeatures { buildConfig = true }

    defaultConfig {
        applicationId = "com.nabdmarket.screenai"
        minSdk = 26
        targetSdk = 35
        versionCode = 3
        versionName = "0.3.0"
        buildConfigField("String", "SCREENAI_API_BASE_URL", "\"$screenAiApiBaseUrl\"")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.20.1")
}
