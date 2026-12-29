package org.hyperledger.ariesframework.ledger

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

// 12id fork change (F18): the ledger read through an indy-vdr-proxy.
class LedgerOverHttpsTest {
    private lateinit var server: MockWebServer

    @Before
    fun start() {
        server = MockWebServer().apply { start() }
    }

    @After
    fun stop() {
        server.shutdown()
    }

    private fun ledger() = LedgerOverHttps(OkHttpClient(), server.url("/").toString())

    private fun question(vararg path: String, times: Map<String, Long> = emptyMap()) =
        LedgerQuestion(path.toList(), times) { throw AssertionError("the library's request is not needed over HTTPS") }

    private fun read(question: LedgerQuestion) = runBlocking { ledger().read(question) }

    @Test
    fun theAnswerIsPassedOnAsItCame() {
        server.enqueue(MockResponse().setBody("""{"op":"REPLY","result":{"data":null}}"""))

        assertEquals("""{"op":"REPLY","result":{"data":null}}""", read(question("schema", "ABC:2:employee badge:1.0")))

        // A schema's name may hold any character: it must stay one part of the path.
        assertEquals("/schema/ABC:2:employee%20badge:1.0", server.takeRequest().path)
    }

    @Test
    fun aNameCannotLeaveItsPartOfThePath() {
        server.enqueue(MockResponse().setBody("{}"))

        read(question("cred_def", "ABC:3:CL:10:a/../b?c#d"))

        assertEquals("/cred_def/ABC:3:CL:10:a%2F..%2Fb%3Fc%23d", server.takeRequest().path)
    }

    @Test
    fun theTimesOfARevocationQuestionAreInTheQuery() {
        server.enqueue(MockResponse().setBody("{}"))

        read(question("rev_reg_delta", "R", times = mapOf("from" to 0L, "to" to 1_798_000_000L)))

        assertEquals("/rev_reg_delta/R?from=0&to=1798000000", server.takeRequest().path)
    }

    @Test
    fun aProxyThatCannotAskNowIsAnUnreachableLedger() {
        for (status in listOf(409, 429, 500, 502, 503, 504)) {
            server.enqueue(MockResponse().setResponseCode(status))
            try {
                read(question("schema", "S"))
                fail("expected LedgerUnreachableException for $status")
            } catch (e: LedgerUnreachableException) {
                assertTrue(e.message!!.contains("HTTP $status"))
            }
        }
    }

    @Test
    fun aRefusedQuestionIsNotAnUnreachableLedger() {
        for (status in listOf(400, 404)) {
            server.enqueue(MockResponse().setResponseCode(status).setBody("Invalid schema ID"))
            try {
                read(question("schema", "S"))
                fail("expected an error for $status")
            } catch (e: Exception) {
                assertFalse(e is LedgerUnreachableException)
                assertTrue(e.message!!.contains("Invalid schema ID"))
            }
        }
    }

    @Test
    fun noConnectionIsAnUnreachableLedger() {
        val ledger = ledger()
        server.shutdown()
        try {
            runBlocking { ledger.read(question("schema", "S")) }
            fail("expected LedgerUnreachableException")
        } catch (e: LedgerUnreachableException) {
            // expected
        }
    }
}
