package com.onetwoid.sdk.internal

import com.onetwoid.sdk.OneTwoIdException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The proof is built while the platform says whether a face check is needed; it leaves only after that answer. */
@OptIn(ExperimentalCoroutinesApi::class)
class WhileCheckingTest {
    private val steps = mutableListOf<String>()

    @Test
    fun `the proof is built at once and sent after the answer`() = runTest {
        val platform = CompletableDeferred<Unit>()
        val answer = async {
            whileChecking({ platform.await() }) { checked -> steps += "built"; checked(); steps += "sent"; "done" }
        }
        runCurrent()
        assertEquals(listOf("built"), steps)
        platform.complete(Unit)
        assertEquals("done", answer.await())
        assertEquals(listOf("built", "sent"), steps)
    }

    @Test
    fun `a needed face check drops the built proof`() = runTest {
        val platform = CompletableDeferred<Unit>()
        val answer = async {
            runCatching {
                whileChecking({ platform.await(); throw OneTwoIdException.BiometricRequired("request") }) { checked ->
                    steps += "built"
                    checked()
                    steps += "sent"
                }
            }
        }
        runCurrent()
        platform.complete(Unit)
        assertTrue(answer.await().exceptionOrNull() is OneTwoIdException.BiometricRequired)
        assertEquals(listOf("built"), steps)
    }

    @Test
    fun `a needed face check does not wait for the proof`() = runTest {
        var finished = false
        val result = runCatching {
            whileChecking({ throw OneTwoIdException.BiometricRequired("request") }) { awaitCancellation().also { finished = true } }
        }
        assertTrue(result.exceptionOrNull() is OneTwoIdException.BiometricRequired)
        assertFalse(finished)
    }

    @Test
    fun `the face check is named even when the proof fails first`() = runTest {
        val platform = CompletableDeferred<Unit>()
        val answer = async {
            runCatching {
                whileChecking({ platform.await(); throw OneTwoIdException.BiometricRequired("request") }) { throw IllegalStateException("no ledger") }
            }
        }
        runCurrent()
        platform.complete(Unit)
        assertTrue(answer.await().exceptionOrNull() is OneTwoIdException.BiometricRequired)
    }

    @Test
    fun `a failed proof is reported when no face check is needed`() = runTest {
        val result = runCatching { whileChecking({ }) { throw IllegalStateException("no ledger") } }
        assertEquals("no ledger", result.exceptionOrNull()?.message)
    }
}
