import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val publicId = "com.bozhen.agenthub.mobile"

android {
    namespace = "com.bozhen.agenthub"
    compileSdk = 35

    defaultConfig {
        applicationId = publicId
        minSdk = 29
        targetSdk = 35
        versionCode = 2
        versionName = "0.1.1"
        resValue("string", "launcher_package", publicId)
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            resValue("string", "launcher_package", "$publicId.debug")
        }
    }

    buildFeatures {
        buildConfig = true
        resValues = true
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            providers.environmentVariable("ROBOLECTRIC_REPO_URL").orNull?.let { url ->
                it.systemProperty("robolectric.dependency.repo.url", url)
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.17")
}
