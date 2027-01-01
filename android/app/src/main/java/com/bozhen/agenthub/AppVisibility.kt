package com.bozhen.agenthub

/**
 * Whether any of the app's windows is on screen. While one is, the phone page
 * already lists every session that needs the user, so no notification goes up.
 */
object AppVisibility {
    @Volatile var resumed = 0
    val visible get() = resumed > 0
}
