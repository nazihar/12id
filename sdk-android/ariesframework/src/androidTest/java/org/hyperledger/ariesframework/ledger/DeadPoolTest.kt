package org.hyperledger.ariesframework.ledger

import androidx.test.filters.LargeTest
import androidx.test.platform.app.InstrumentationRegistry
import indy_vdr_uniffi.ErrorCode
import indy_vdr_uniffi.Ledger
import indy_vdr_uniffi.Pool
import indy_vdr_uniffi.openPool
import indy_vdr_uniffi.setProtocolVersion
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * 12id fork change (F14), with the real Indy VDR library: a pool whose network thread has ended is replaced, and the
 * read succeeds on the new pool. An address the library cannot connect to ends the thread, as losing the network can.
 */
class DeadPoolTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val genesis = InstrumentationRegistry.getInstrumentation().context.assets.open("bcovrin-genesis.txn").bufferedReader().readText()

    private fun pool(name: String, transactions: String): Pool {
        val file = File(context.cacheDir, name).apply { writeText(transactions) }
        return openPool(file.absolutePath, null, null)
    }

    private suspend fun readSchema(pool: Pool): String =
        pool.submitRequest(Ledger().buildGetSchemaRequest(null, "Th7MpTaRZVRYnPiabds81Y:2:no-such-schema:1.0"))

    @Test
    @LargeTest
    fun aPoolWhoseNetworkThreadHasEndedIsReplaced() = runBlocking {
        setProtocolVersion(2)
        val dead = pool("dead.txn", genesis.replace(Regex("\"client_ip\":\"[^\"]*\""), "\"client_ip\":\"no such host\""))
        // The first read ends the thread. From then on the pool answers every request with Resource.
        try {
            readSchema(dead)
            fail("a pool without reachable nodes cannot answer")
        } catch (e: ErrorCode) {
            // Which error the first read gets does not matter.
        }
        try {
            readSchema(dead)
            fail("expected Resource")
        } catch (e: ErrorCode.Resource) {
            assertTrue(e.message!!, e.message!!.contains("networker"))
        }

        var reopened = 0
        val response = reachingLedger(dead, reopen = { reopened++; pool("live.txn", genesis) }) { readSchema(it) }

        assertEquals(1, reopened)
        assertTrue(response, response.contains("\"op\":\"REPLY\""))
    }
}
