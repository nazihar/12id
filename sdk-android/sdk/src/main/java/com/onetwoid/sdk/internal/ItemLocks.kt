package com.onetwoid.sdk.internal

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.ConcurrentHashMap

/**
 * One lock per offer or proof request. An item stays pending until its answer is sent, so a second tap
 * can come while the first is still sending: it waits here, and then finds the item answered.
 */
internal class ItemLocks {
    private val locks = ConcurrentHashMap<String, Mutex>()

    suspend fun <T> withLock(id: String, block: suspend () -> T): T = locks.computeIfAbsent(id) { Mutex() }.withLock { block() }
}
