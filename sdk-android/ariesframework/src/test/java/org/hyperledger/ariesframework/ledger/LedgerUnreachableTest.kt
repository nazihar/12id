package org.hyperledger.ariesframework.ledger

import indy_vdr_uniffi.ErrorCode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.fail
import org.junit.Test

// 12id fork change (F14): a ledger that does not answer is told apart from one that refuses.
class LedgerUnreachableTest {
    @Test
    fun noAnswerIsUnreachable() {
        for (error in listOf(ErrorCode.PoolTimeout("Request was interrupted"), ErrorCode.Connection("x"), ErrorCode.PoolNoConsensus("x"))) {
            try {
                reachingLedger<String> { throw error }
                fail("expected LedgerUnreachableException for $error")
            } catch (e: LedgerUnreachableException) {
                assertSame(error, e.cause)
            }
        }
    }

    @Test
    fun aRefusalIsPassedOnAsItIs() {
        val refusal = ErrorCode.PoolRequestFailed("not found")
        try {
            reachingLedger<String> { throw refusal }
            fail("expected the refusal")
        } catch (e: ErrorCode) {
            assertSame(refusal, e)
        }
    }

    @Test
    fun anAnswerIsReturned() = assertEquals("reply", reachingLedger { "reply" })
}
