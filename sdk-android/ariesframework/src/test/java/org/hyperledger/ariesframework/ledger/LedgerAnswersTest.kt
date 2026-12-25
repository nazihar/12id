package org.hyperledger.ariesframework.ledger

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

// 12id fork change (F16): the ledger is asked each question once.
class LedgerAnswersTest {
    private val answers = LedgerAnswers()
    private val reads = AtomicInteger()

    @Test
    fun equalQuestionsAtOnceAreOneRead() = runBlocking {
        val ledger = CompletableDeferred<Unit>()
        val cards = List(46) {
            async {
                answers.delta("registry", 0, 1000) {
                    reads.incrementAndGet()
                    ledger.await()
                    "delta" to 900
                }
            }
        }
        yield()
        ledger.complete(Unit)
        assertEquals(setOf("delta" to 900), cards.awaitAll().toSet())
        assertEquals(1, reads.get())
    }

    @Test
    fun aDefinitionIsReadOnce() = runBlocking {
        repeat(3) { assertEquals("definition", answers.definition("id") { reads.incrementAndGet(); "definition" }) }
        assertEquals("other", answers.definition("other id") { "other" })
        assertEquals(1, reads.get())
    }

    @Test
    fun aFailedReadIsNotKept() = runBlocking {
        val noNetwork = LedgerUnreachableException("no answer", IOException())
        try {
            answers.definition("id") { throw noNetwork }
            fail("expected LedgerUnreachableException")
        } catch (e: LedgerUnreachableException) {
            assertEquals("no answer", e.message)
        }
        assertEquals("definition", answers.definition("id") { "definition" })
    }

    @Test
    fun everyoneWaitingForAFailedReadGetsItsError() = runBlocking {
        val ledger = CompletableDeferred<Unit>()
        val waiting = List(3) {
            async {
                runCatching {
                    answers.definition("id") {
                        reads.incrementAndGet()
                        ledger.await()
                        throw LedgerUnreachableException("no answer", IOException())
                    }
                }
            }
        }
        yield()
        ledger.complete(Unit)
        assertTrue(waiting.awaitAll().all { it.exceptionOrNull() is LedgerUnreachableException })
        assertEquals(1, reads.get())
    }

    @Test
    fun aCallerThatGivesUpLeavesTheReadToTheOthers() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val ledger = CompletableDeferred<Unit>()
        val read: suspend () -> String = { reads.incrementAndGet(); started.complete(Unit); ledger.await(); "definition" }
        val first = launch { answers.definition("id", read) }
        started.await()
        val second = async { answers.definition("id", read) }
        yield()
        first.cancelAndJoin()
        ledger.complete(Unit)
        assertEquals("definition", second.await())
        assertEquals(1, reads.get())
    }

    /** The registry answers a proof request for 1000 with its last entry, of 900; the proof then asks for 900. */
    @Test
    fun theProofAsksForTheTimeOfTheLastEntryWithoutAnotherRead() = runBlocking {
        val (_, timestamp) = answers.delta("registry", 0, 1000) { reads.incrementAndGet(); "delta" to 900 }
        assertEquals("delta" to 900, answers.delta("registry", 0, timestamp) { reads.incrementAndGet(); "again" to 900 })
        assertEquals(1, reads.get())
    }

    /** The first read came just before the revocation, in the same second: the request keeps its answer, the next one reads. */
    @Test
    fun aCardRevokedInTheSecondOfTheRequest() = runBlocking {
        answers.delta("registry", 0, 1000) { "not revoked" to 900 }
        assertEquals("not revoked", answers.delta("registry", 0, 1000) { "revoked" to 1000 }.first)
        assertEquals("not revoked", answers.delta("registry", 0, 900) { "revoked" to 1000 }.first)
        assertEquals("revoked", answers.delta("registry", 0, 1001) { "revoked" to 1000 }.first)
    }

    @Test
    fun registriesAreKeptApart() = runBlocking {
        answers.delta("registry", 0, 1000) { "one" to 900 }
        assertEquals("two", answers.delta("other", 0, 1000) { "two" to 900 }.first)
    }

    @Test
    fun forgettingReadsAgain() = runBlocking {
        answers.definition("id") { "old" }
        answers.schema("id") { "old" to 1 }
        answers.delta("registry", 0, 1000) { "old" to 900 }
        answers.forget()
        assertEquals("new", answers.definition("id") { "new" })
        assertEquals("new", answers.schema("id") { "new" to 1 }.first)
        assertEquals("new", answers.delta("registry", 0, 1000) { "new" to 900 }.first)
    }

    @Test
    fun onlySoManyAreKeptAndTheLeastUsedGoesFirst() = runBlocking {
        val kept = SharedReads<Int, String>(maxKept = 3)
        for (key in 1..3) kept.get(key) { "first" }
        kept.get(1) { "again" }
        kept.get(4) { "first" }
        assertEquals("first", kept.get(1) { "again" })
        assertEquals("again", kept.get(2) { "again" })
    }
}
