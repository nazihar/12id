package org.hyperledger.ariesframework.ledger

import indy_vdr_uniffi.ErrorCode
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.fail
import org.junit.Test

// 12id fork change (F14): a ledger that does not answer is told apart from one that refuses, and a dead pool is replaced.
class LedgerUnreachableTest {
    private val pools = mutableListOf<String>()

    /** Reads on "first"; a reopened pool is "second". */
    private fun read(answer: (String) -> String): String = runBlocking {
        reachingLedger("first", reopen = { "second" }) { pool ->
            pools += pool
            answer(pool)
        }
    }

    @Test
    fun noAnswerIsUnreachable() {
        for (error in listOf(ErrorCode.PoolTimeout("Request was interrupted"), ErrorCode.Connection("x"), ErrorCode.PoolNoConsensus("x"))) {
            pools.clear()
            try {
                read { throw error }
                fail("expected LedgerUnreachableException for $error")
            } catch (e: LedgerUnreachableException) {
                assertSame(error, e.cause)
            }
            assertEquals("the pool still works, so it is kept", listOf("first"), pools)
        }
    }

    @Test
    fun aRefusalIsPassedOnAsItIs() {
        val refusal = ErrorCode.PoolRequestFailed("not found")
        try {
            read { throw refusal }
            fail("expected the refusal")
        } catch (e: ErrorCode) {
            assertSame(refusal, e)
        }
    }

    @Test
    fun aDeadPoolIsReplacedAndTheReadMadeAgain() {
        val reply = read { pool -> if (pool == "first") throw ErrorCode.Resource("Error sending networker event") else "reply" }

        assertEquals("reply", reply)
        assertEquals(listOf("first", "second"), pools)
    }

    @Test
    fun theReadIsMadeAgainOnlyOnce() {
        try {
            read { throw ErrorCode.Resource("Error sending networker event") }
            fail("expected LedgerUnreachableException")
        } catch (e: LedgerUnreachableException) {
            assertEquals(listOf("first", "second"), pools)
        }
    }

    @Test
    fun theNewPoolCanBeOffline() {
        try {
            read { pool -> throw if (pool == "first") ErrorCode.Resource("dead") else ErrorCode.PoolTimeout("x") }
            fail("expected LedgerUnreachableException")
        } catch (e: LedgerUnreachableException) {
            assertEquals(listOf("first", "second"), pools)
        }
    }
}
