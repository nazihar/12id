package com.onetwoid.sdk.internal

import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/**
 * Runs [work] while [check] is still being answered. [work] gets a function that waits for the check and must call it
 * before its first effect. A refused check ends the work, and its error wins over one of the work's.
 */
internal suspend fun <T> whileChecking(check: suspend () -> Unit, work: suspend (checked: suspend () -> Unit) -> T): T = coroutineScope {
    val checking = async { check() }
    try {
        work { checking.await() }
    } catch (e: Exception) {
        checking.await()
        throw e
    }
}
