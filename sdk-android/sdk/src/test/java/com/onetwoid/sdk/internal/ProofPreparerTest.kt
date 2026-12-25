package com.onetwoid.sdk.internal

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException

/** A proof request is prepared once, a few at a time, and a failure is nobody's problem. */
@OptIn(ExperimentalCoroutinesApi::class)
class ProofPreparerTest {
    @Test
    fun `a request is prepared once however often the app looks at it`() = runTest {
        val prepared = mutableListOf<String>()
        val preparer = ProofPreparer(backgroundScope) { prepared += it }
        repeat(3) {
            preparer.start("request-1")
            runCurrent()
        }
        preparer.start("request-2")
        runCurrent()
        assertEquals(listOf("request-1", "request-2"), prepared)
    }

    @Test
    fun `at most three are prepared at a time`() = runTest {
        val ledger = CompletableDeferred<Unit>()
        val prepared = mutableListOf<String>()
        val preparer = ProofPreparer(backgroundScope) { prepared += it; ledger.await() }
        for (id in listOf("a", "b", "c", "d", "e")) preparer.start(id)
        runCurrent()
        assertEquals(listOf("a", "b", "c"), prepared)
        ledger.complete(Unit)
        runCurrent()
        assertEquals(listOf("a", "b", "c", "d", "e"), prepared)
    }

    @Test
    fun `without a network the next look tries again`() = runTest {
        var tries = 0
        val preparer = ProofPreparer(backgroundScope) { if (++tries == 1) throw IOException("offline") }
        repeat(3) {
            preparer.start("request")
            runCurrent()
        }
        assertEquals(2, tries)
    }
}
