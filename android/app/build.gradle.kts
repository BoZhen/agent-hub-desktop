import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val publicId = "com.bozhen.agenthub.mobile"
// All clients share one release version. Android also needs a monotonic build number.
val packageJson = rootProject.file("../app/package.json")
val clientVersion = (JsonSlurper().parse(packageJson) as Map<*, *>)["version"] as String

android {
    namespace = "com.bozhen.agenthub"
    compileSdk = 35

    defaultConfig {
        applicationId = publicId
        minSdk = 29
        targetSdk = 35
        versionCode = 3
        versionName = clientVersion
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
