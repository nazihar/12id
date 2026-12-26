package org.hyperledger.ariesframework.util

import org.slf4j.Logger

/** 12id fork change (F16): a Debug line `Step <name>: <n> ms`, which `smoke/sdk-android-speed.ts` adds up. */
internal inline fun <T> Logger.timed(step: String, block: () -> T): T {
    val started = System.nanoTime()
    return block().also { debug("Step $step: ${(System.nanoTime() - started) / 1_000_000} ms") }
}
