import java.net.URI
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
}

// Select the sandbox explicitly for this Gradle invocation.
val ecocashSandboxDebug = (gradle.startParameter.projectProperties["ECOCASH_SANDBOX_DEBUG"] ?: "false").let {
    if (it != "true" && it != "false") {
        throw GradleException("ECOCASH_SANDBOX_DEBUG must be true or false.")
    }
    it == "true"
}

if (!ecocashSandboxDebug && file("google-services.json").exists()) {
    pluginManager.apply(libs.plugins.google.services.get().pluginId)
    pluginManager.apply(libs.plugins.crashlytics.get().pluginId)
}

val ecocashTopUpEnabled = providers.gradleProperty("ECOCASH_TOP_UP_ENABLED").orNull
    ?: System.getenv("ECOCASH_TOP_UP_ENABLED")
    ?: "false"
if (ecocashTopUpEnabled != "true" && ecocashTopUpEnabled != "false") {
    throw GradleException("ECOCASH_TOP_UP_ENABLED must be true or false.")
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    }
}

val keystoreProperties = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    }
}

fun signingValue(name: String, property: String): String {
    return System.getenv(name)?.trim().orEmpty().ifEmpty {
        keystoreProperties.getProperty(property)?.trim().orEmpty()
    }
}

val releaseStoreFile = signingValue("RIDER_RELEASE_STORE_FILE", "storeFile")
val releaseStorePassword = signingValue("RIDER_RELEASE_STORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("RIDER_RELEASE_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("RIDER_RELEASE_KEY_PASSWORD", "keyPassword")
val releaseStoreType = signingValue("RIDER_RELEASE_STORE_TYPE", "storeType")

val configuredApiBaseUrl = localProperties.getProperty("API_BASE_URL")?.trim().orEmpty().trimEnd('/')
// Debug-only. Release reads API_BASE_URL and never this value.
val debugApiBaseUrl = localProperties.getProperty("DEBUG_API_BASE_URL")?.trim().orEmpty().trimEnd('/')
val developmentApiBaseUrl = "https://riders-backend-development-development.up.railway.app"
val ecocashSandboxApiBaseUrl = if (ecocashSandboxDebug) {
    val url = (providers.gradleProperty("ECOCASH_SANDBOX_API_BASE_URL").orNull
        ?: localProperties.getProperty("ECOCASH_SANDBOX_API_BASE_URL")).orEmpty().trim().removeSuffix("/")
    val sandboxOrigin = Regex("https://(?:[a-z0-9]+-)*ecocash-sandbox(?:-[a-z0-9]+)*\\.up\\.railway\\.app")
    if (!sandboxOrigin.matches(url) || url.equals(configuredApiBaseUrl, ignoreCase = true)) {
        throw GradleException("ECOCASH_SANDBOX_API_BASE_URL must be the dedicated HTTPS Railway EcoCash sandbox origin.")
    }
    url
} else {
    ""
}

fun apiBaseUrl(release: Boolean): String {
    if (release) {
        return configuredApiBaseUrl
    }
    // Empty in a debug build. The app then uses the emulator host or the phone
    // loopback that adb reverse forwards. A local DEBUG_API_BASE_URL is only an
    // explicit override for a phone that cannot use adb reverse.
    val debugOrigin = runCatching { URI(debugApiBaseUrl) }.getOrNull()
    val localHost = Regex("localhost|\\[::1]|(?:10|127)[.]\\d+[.]\\d+[.]\\d+|192[.]168[.]\\d+[.]\\d+|172[.](?:1[6-9]|2[0-9]|3[01])[.]\\d+[.]\\d+")
    return debugApiBaseUrl.takeIf {
        debugOrigin?.scheme in setOf("http", "https") && debugOrigin?.host?.matches(localHost) == true
    }.orEmpty()
}

gradle.taskGraph.whenReady {
    val buildingRelease = allTasks.any { it.name.contains("Release", ignoreCase = false) }
    if (buildingRelease && ecocashSandboxDebug) {
        throw GradleException("ECOCASH_SANDBOX_DEBUG can only be used with debug tasks.")
    }
    if (buildingRelease && !configuredApiBaseUrl.startsWith("https://")) {
        throw GradleException("The release build requires an https API_BASE_URL in local.properties.")
    }
    if (buildingRelease && debugApiBaseUrl.isNotEmpty() && apiBaseUrl(true) == debugApiBaseUrl) {
        val releaseHost = try {
            URI(apiBaseUrl(true)).host
        } catch (_: Exception) {
            null
        }
        // A debug override that points at the same production host is not a local API.
        if (releaseHost != "motorcycle-delivery-production.up.railway.app") {
            throw GradleException("The release build cannot use DEBUG_API_BASE_URL.")
        }
    }
    if (buildingRelease && (releaseStoreFile.isEmpty() || releaseStorePassword.isEmpty() || releaseKeyAlias.isEmpty() || releaseKeyPassword.isEmpty())) {
        throw GradleException("The release build requires signing credentials in keystore.properties or RIDER_RELEASE_* environment variables.")
    }
}

android {
    // adb install without a user also enables the package for Samsung's dual-app
    // user, which adds a second Home screen icon. Debug installs stay on the owner.
    installation {
        installOptions.addAll(listOf("--user", "0"))
    }

    namespace = "com.riders.rider"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        applicationId = "com.riders.rider"
        minSdk = 24
        targetSdk = 36
        versionCode = 6
        versionName = "1.0.5"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("long", "GPS_TRACE_UNTIL", "0L")
        buildConfigField("String", "API_BASE_URL", "\"${apiBaseUrl(false)}\"")
        buildConfigField("Boolean", "ECOCASH_TOP_UP_ENABLED", ecocashTopUpEnabled)
        manifestPlaceholders["RIDER_APP_LABEL"] = "@string/app_name"
        manifestPlaceholders["GOOGLE_MAPS_API_KEY"] = localProperties.getProperty("GOOGLE_MAPS_API_KEY")?.trim().orEmpty()
            .ifEmpty { System.getenv("GOOGLE_MAPS_API_KEY")?.trim().orEmpty() }
    }

    signingConfigs {
        create("release") {
            if (releaseStoreFile.isNotEmpty()) {
                storeFile = file(releaseStoreFile)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                if (releaseStoreType.isNotEmpty()) {
                    storeType = releaseStoreType
                }
            }
        }
    }

    buildTypes {
        debug {
            manifestPlaceholders["DEBUG_CLEARTEXT_TRAFFIC"] = (!ecocashSandboxDebug).toString()
            if (ecocashSandboxDebug) {
                applicationIdSuffix = ".ecocashsandbox"
                versionNameSuffix = "-ecocash-sandbox"
                buildConfigField("String", "API_BASE_URL", "\"$ecocashSandboxApiBaseUrl\"")
                buildConfigField("Boolean", "ECOCASH_TOP_UP_ENABLED", "true")
            }
        }
        create("development") {
            initWith(getByName("debug"))
            matchingFallbacks += "debug"
            applicationIdSuffix = ".development"
            versionNameSuffix = "-development"
            manifestPlaceholders["RIDER_APP_LABEL"] = "@string/app_name_development"
            manifestPlaceholders["GOOGLE_MAPS_API_KEY"] = localProperties
                .getProperty("DEVELOPMENT_GOOGLE_MAPS_ANDROID_KEY")?.trim().orEmpty()
            buildConfigField("String", "API_BASE_URL", "\"$developmentApiBaseUrl\"")
            val traceUntil = providers.gradleProperty("gpsTraceUntil").orNull?.toLongOrNull() ?: 0L
            buildConfigField("long", "GPS_TRACE_UNTIL", "${traceUntil}L")
            buildConfigField("Boolean", "ECOCASH_TOP_UP_ENABLED", "true")
        }
        release {
           isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            buildConfigField("String", "API_BASE_URL", "\"${apiBaseUrl(true)}\"")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

// The Development package has no matching production Firebase client.
tasks.matching { it.name == "processDevelopmentGoogleServices" }.configureEach { enabled = false }

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    coreLibraryDesugaring(libs.desugar.jdk)
    implementation(libs.core.ktx)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.runtime)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.navigation.compose)
    implementation(libs.hilt.android)
    implementation(libs.hilt.navigation)
    ksp(libs.hilt.compiler)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)
    implementation(libs.datastore)
    implementation(libs.retrofit)
    implementation(libs.serialization.json)
    implementation(libs.serialization.converter)
    implementation(libs.okhttp)
    implementation(libs.security.crypto)
    implementation(libs.coroutines)
    implementation(libs.play.location)
    implementation(libs.play.maps)
    implementation(libs.maps.compose)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.firebase.crashlytics)
    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.mockwebserver)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test)
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}
