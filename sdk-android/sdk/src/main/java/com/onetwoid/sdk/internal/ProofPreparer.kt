package com.onetwoid.sdk.internal

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.util.concurrent.ConcurrentHashMap

/**
 * Does the slow part of answering a proof request while the user reads it: what [prepare] reads and computes is kept
 * by the framework, and the answer finds it there or waits for it. Once for each request and at most three at a time.
 * A failure changes nothing for the app: the answer does the work itself, and the next look at the request tries again.
 */
internal class ProofPreparer(private val scope: CoroutineScope, private val prepare: suspend (String) -> Unit) {
    private val started = ConcurrentHashMap.newKeySet<String>()
    private val slots = Semaphore(MAX_AT_ONCE)

    fun start(requestId: String) {
        if (!started.add(requestId)) return
        scope.launch {
            try {
                slots.withPermit { prepare(requestId) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                started.remove(requestId)
                SdkLog.debug("proof request $requestId could not be prepared: ${e.message}")
            }
        }
    }

    companion object {
        const val MAX_AT_ONCE = 3
    }
}
