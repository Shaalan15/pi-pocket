import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.io.File
import java.util.Base64

plugins {
    // AGP 9 has built-in Kotlin support; the org.jetbrains.kotlin.android plugin must NOT be
    // applied anymore (the compose + serialization KGP plugins below are still required).
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// Release signing is driven by CI. The root GitHub workflow decodes the keystore to a file
// and passes PI_POCKET_KEYSTORE (path) plus PI_POCKET_KEYSTORE_PASSWORD/PI_POCKET_KEY_ALIAS/
// PI_POCKET_KEY_PASSWORD; the base64 spelling from the task spec (KEYSTORE_BASE64 -> decoded
// to build/keys/release.keystore) is also supported. Both work as env vars or -P properties.
// When signing inputs are absent the config is skipped so an unsigned assembleRelease works
// (CI falls back to assembleDebug in that case).
val secret: (String) -> String? = { name ->
    (findProperty(name) as String?)?.takeIf { it.isNotBlank() } ?: System.getenv(name)?.takeIf { it.isNotBlank() }
}
val keystoreBase64: String? = secret("KEYSTORE_BASE64")
val keystorePath: String? = secret("PI_POCKET_KEYSTORE")
val keystorePassword: String? = secret("KEYSTORE_PASSWORD") ?: secret("PI_POCKET_KEYSTORE_PASSWORD")
val keystoreAlias: String? = secret("KEY_ALIAS") ?: secret("PI_POCKET_KEY_ALIAS")
val keystoreKeyPassword: String? = secret("KEY_PASSWORD") ?: secret("PI_POCKET_KEY_PASSWORD")
val signingConfigured: Boolean =
    keystorePassword != null && keystoreAlias != null && keystoreKeyPassword != null &&
        (keystoreBase64 != null || keystorePath != null)

android {
    namespace = "com.pipocket"
    compileSdk = 37
    compileSdkMinor = 2 // Compose BOM 2026.12.00 libs require API 37.1+; stable minor platform android-37.2

    defaultConfig {
        applicationId = "com.pipocket"
        minSdk = 33
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
    }

    signingConfigs {
        if (signingConfigured) {
            val keystoreFile = keystorePath?.let { File(it) }
                ?: layout.buildDirectory.file("keys/release.keystore").get().asFile.also { f ->
                    f.parentFile?.mkdirs()
                    f.writeBytes(Base64.getMimeDecoder().decode(keystoreBase64!!))
                }
            create("release") {
                storeFile = keystoreFile
                storePassword = keystorePassword
                keyAlias = keystoreAlias
                keyPassword = keystoreKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false // v1: R8 off per DESIGN.md
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.core)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.zxing.android.embedded)
    debugImplementation(libs.androidx.compose.ui.tooling)
}
