package com.onetwoid.sdk.internal

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** A second answer to the same offer waits for the first; other offers do not. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemLocksTest {
    @Test
    fun `a second tap waits until the first answer is sent`() = runTest {
        val locks = ItemLocks()
        val sent = CompletableDeferred<Unit>()
        val order = mutableListOf<String>()
        launch { locks.withLock("offer-1") { order += "first"; sent.await(); order += "first sent" } }
        launch { locks.withLock("offer-1") { order += "second" } }
        launch { locks.withLock("offer-2") { order += "other offer" } }
        runCurrent()
        assertEquals(listOf("first", "other offer"), order)
        sent.complete(Unit)
        runCurrent()
        assertEquals(listOf("first", "other offer", "first sent", "second"), order)
    }

    @Test
    fun `a failed answer frees the offer for the next try`() = runTest {
        val locks = ItemLocks()
        runCatching { locks.withLock("offer-1") { error("not sent") } }
        assertEquals("sent", locks.withLock("offer-1") { "sent" })
    }
}
