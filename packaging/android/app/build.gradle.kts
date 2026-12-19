// The Android app: a WebView around the web app, with Python (Pyodide) running the server in the page.
// Before building, put the page together:  python packaging/android/build_bundle.py
//   ./gradlew assembleRelease -PappVersion=2.1.0
// Release signing comes from the environment (ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS,
// ANDROID_KEY_PASSWORD), set by the release workflow from repository secrets; without them the debug key is used.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val appVersion = (project.findProperty("appVersion") as String?) ?: "0.0.0"
val versionNumbers = Regex("\\d+").findAll(appVersion).map { it.value.toInt() }.toList() + listOf(0, 0, 0)
val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "io.github.aaronmathew026.pianalytics"
    compileSdk = 34

    defaultConfig {
        applicationId = "io.github.aaronmathew026.pianalytics"
        minSdk = 26
        targetSdk = 34
        versionCode = maxOf(1, versionNumbers[0] * 10000 + versionNumbers[1] * 100 + versionNumbers[2])
        versionName = appVersion
    }

    signingConfigs {
        create("release") {
            if (keystore != null) {
                storeFile = file(keystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    androidResources {
        // already compressed, or read faster uncompressed
        noCompress += listOf("wasm", "zip", "whl", "mjs", "ogg", "mp3", "m4a")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.webkit:webkit:1.11.0")
    testImplementation("junit:junit:4.13.2")
}

val checkBundle by tasks.registering {
    doLast {
        if (!file("src/main/assets/www/index.html").exists() || !file("src/main/assets/www/pyodide/site.zip").exists()) {
            throw GradleException("The page is missing: run  python packaging/android/build_bundle.py  first")
        }
    }
}
tasks.named("preBuild") { dependsOn(checkBundle) }
