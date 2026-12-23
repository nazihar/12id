package org.hyperledger.ariesframework.routing

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.datetime.Instant
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.agent.UnsupportedMessageException
import org.hyperledger.ariesframework.routing.repository.InboundMessageRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import kotlin.time.Duration.Companion.seconds

/** 12id fork change (F15): messages from the mediator are kept until they are handled. The first seven are the iOS fork's. */
class MessageInboxTest {
    private class MemoryStore : InboxStore {
        val records = linkedMapOf<String, InboundMessageRecord>()
        var full = false

        override suspend fun save(record: InboundMessageRecord) {
            yield()
            if (full) throw IOException("disk full")
            records[record.id] = record
        }

        override suspend fun update(record: InboundMessageRecord) {
            records[record.id] = record
        }

        override suspend fun deleteById(id: String) {
            records.remove(id)
        }

        override suspend fun getAll() = records.values.toList()
    }

    private val store = MemoryStore()
    private var time = Instant.fromEpochSeconds(1_000_000)
    private val handled = mutableListOf<String>()
    private val savedWhenHandled = mutableListOf<Int>()
    private val failures = mutableMapOf<String, suspend () -> Unit>()

    private fun message(name: String) = EncryptedMessage("", "", name, "")
    private fun kept() = store.records.values.map { it.message.ciphertext }

    private fun inbox() = MessageInbox(store, { time }) {
        savedWhenHandled += store.records.size
        handled += it.ciphertext
        failures[it.ciphertext]?.invoke()
    }

    private fun offline(name: String) {
        failures[name] = { throw IOException("no connection") }
    }

    @Test
    fun `the whole batch is saved before the first message is handled`() = runTest {
        var savedAtSignal = 0
        inbox().receive(listOf(message("a"), message("b"), message("c"))) { savedAtSignal = store.records.size }
        assertEquals(3, savedAtSignal)
        assertEquals(listOf(3, 2, 1), savedWhenHandled)
        assertEquals(listOf("a", "b", "c"), handled)
        assertTrue(kept().isEmpty())
    }

    @Test
    fun `a failed message is kept and does not stop the others`() = runTest {
        offline("a")
        inbox().receive(listOf(message("a"), message("b")))
        assertEquals(listOf("a", "b"), handled)
        assertEquals(listOf("a"), kept())
        assertEquals(1, store.records.values.single().attempts)
    }

    @Test
    fun `a kept message waits for its pause`() = runTest {
        offline("a")
        val inbox = inbox()
        inbox.receive(listOf(message("a")))
        inbox.replay()
        assertEquals(listOf("a"), handled)

        time += MessageInbox.FIRST_PAUSE
        failures.clear()
        inbox.replay()
        assertEquals(listOf("a", "a"), handled)
        assertTrue(kept().isEmpty())
    }

    @Test
    fun `the next start tries everything at once`() = runTest {
        offline("a")
        inbox().receive(listOf(message("a")))
        failures.clear()
        inbox().replay(all = true)
        assertEquals(listOf("a", "a"), handled)
        assertTrue(kept().isEmpty())
    }

    @Test
    fun `pauses grow to an hour`() = runTest {
        offline("a")
        val inbox = inbox()
        inbox.receive(listOf(message("a")))
        val pauses = List(12) {
            val next = store.records.values.single().nextAttemptAt
            (next - time).also {
                time = next
                inbox.replay()
            }
        }
        assertEquals(listOf(5.seconds, 10.seconds, 20.seconds, 40.seconds), pauses.take(4))
        assertEquals(MessageInbox.MAX_PAUSE, pauses.last())
    }

    @Test
    fun `a message is dropped after a week`() = runTest {
        offline("a")
        val inbox = inbox()
        inbox.receive(listOf(message("a")))
        time += MessageInbox.MAX_AGE + 1.seconds
        inbox.replay()
        assertTrue(kept().isEmpty())
    }

    @Test
    fun `a message nobody handles is dropped at once`() = runTest {
        failures["a"] = { throw UnsupportedMessageException("unknown") }
        inbox().receive(listOf(message("a")))
        assertTrue(kept().isEmpty())
    }

    @Test
    fun `a message that cannot be saved is still handled`() = runTest {
        store.full = true
        inbox().receive(listOf(message("a")))
        assertEquals(listOf("a"), handled)
    }

    @Test
    fun `cancelling keeps what is not handled yet`() = runTest {
        failures["a"] = { CompletableDeferred<Unit>().await() }
        val inbox = inbox()
        val job = launch { inbox.receive(listOf(message("a"), message("b"))) }
        while (handled.isEmpty()) yield()
        job.cancelAndJoin()
        assertEquals(listOf("a", "b"), kept())

        failures.clear()
        inbox.replay(all = true)
        assertEquals(listOf("a", "a", "b"), handled)
    }

    @Test
    fun `cancelling while the batch is being saved still saves all of it`() = runTest {
        val inbox = inbox()
        val job = launch { inbox.receive(listOf(message("a"), message("b"), message("c"))) }
        yield()
        assertTrue(kept().isEmpty())
        job.cancelAndJoin()
        // Whether the cancelled call still handles them does not matter: none is lost.
        assertEquals(setOf("a", "b", "c"), (kept() + handled).toSet())
    }

    @Test
    fun `a timeout inside the handler is a failure like any other`() = runTest {
        failures["a"] = { withTimeout(1.seconds) { CompletableDeferred<Unit>().await() } }
        inbox().receive(listOf(message("a"), message("b")))
        assertEquals(listOf("a", "b"), handled)
        assertEquals(1, store.records.values.single().attempts)
    }

    @Test
    fun `a message being handled is not handled again by a replay`() = runTest {
        val release = CompletableDeferred<Unit>()
        failures["a"] = { release.await() }
        val inbox = inbox()
        val job = launch { inbox.receive(listOf(message("a"))) }
        while (handled.isEmpty()) yield()
        inbox.replay(all = true)
        release.complete(Unit)
        job.join()
        assertEquals(listOf("a"), handled)
        assertTrue(kept().isEmpty())
    }
}
