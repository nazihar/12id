package org.hyperledger.ariesframework.proofs

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.hyperledger.ariesframework.ledger.LedgerUnreachableException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

// 12id fork change (F16): a proof that prepared data could not make is built once more from fresh data.
class FreshDataTest {
    private val steps = mutableListOf<String>()

    private fun run(vararg results: () -> String): String = runBlocking {
        val next = results.iterator()
        onceMoreWithFreshData({ steps += "forget" }) {
            steps += "build"
            next.next()()
        }
    }

    @Test
    fun aProofThatWorksIsBuiltOnce() {
        assertEquals("proof", run({ "proof" }))
        assertEquals(listOf("build"), steps)
    }

    @Test
    fun aFailedProofIsBuiltAgainAfterForgetting() {
        assertEquals("proof", run({ throw Exception("bad state") }, { "proof" }))
        assertEquals(listOf("build", "forget", "build"), steps)
    }

    @Test
    fun theSecondFailureIsFinal() {
        val second = Exception("still bad")
        try {
            run({ throw Exception("bad") }, { throw second })
            fail("expected the second error")
        } catch (e: Exception) {
            assertSame(second, e)
        }
        assertEquals(listOf("build", "forget", "build"), steps)
    }

    @Test
    fun withoutANetworkOrAUserThereIsNoSecondTry() {
        for (error in listOf(LedgerUnreachableException("no answer", IOException()), CancellationException("closed"))) {
            steps.clear()
            try {
                run({ throw error })
                fail("expected $error")
            } catch (e: Exception) {
                assertSame(error, e)
            }
            assertEquals(listOf("build"), steps)
        }
    }
}
