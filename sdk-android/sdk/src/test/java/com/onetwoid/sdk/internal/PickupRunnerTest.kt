package com.onetwoid.sdk.internal

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.hyperledger.ariesframework.agent.AgentEvents
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.time.Duration.Companion.seconds

/** The SDK's only path to the mediator: one pickup at a time, answered by the framework's PickupEvent (F4). */
class PickupRunnerTest {
    /** Like the framework over HTTP: the batch is processed, and its event published, inside send(). */
    private class FakeMediator {
        val bus = MutableSharedFlow<Any>()
        val queue = ArrayDeque<Int>()
        var inFlight = 0
        var maxInFlight = 0
        var sends = 0
        var silent = false

        suspend fun send() {
            sends++
            inFlight++
            maxInFlight = maxOf(maxInFlight, inFlight)
            delay(100)
            inFlight--
            // A failed send is swallowed by the framework: nothing is published.
            if (!silent) bus.emit(AgentEvents.PickupEvent(queue.removeFirstOrNull() ?: 0))
        }
    }

    private fun TestScope.runner(mediator: FakeMediator) = PickupRunner(backgroundScope, send = mediator::send, events = mediator.bus, batchTimeout = 15.seconds)

    @Test
    fun `a batch returns the number of messages it delivered`() = runTest {
        val mediator = FakeMediator().apply { queue.add(3) }
        assertEquals(3, runner(mediator).batch("window"))
    }

    @Test
    fun `a batch that never answers counts as failed`() = runTest {
        val mediator = FakeMediator().apply { silent = true }
        assertNull(runner(mediator).batch("window"))
        // The wait starts before the send (subscribe first), so it ends 15 s after the call.
        assertEquals(15_000L, testScheduler.currentTime)
    }

    @Test
    fun `drain asks until a batch comes back empty`() = runTest {
        val mediator = FakeMediator().apply { queue.addAll(listOf(10, 10, 4)) }
        assertTrue(runner(mediator).drain("sync", 20.seconds))
        assertEquals(4, mediator.sends)
    }

    @Test
    fun `drain stops at a failed batch`() = runTest {
        val mediator = FakeMediator().apply { silent = true }
        assertFalse(runner(mediator).drain("sync", 60.seconds))
        assertEquals(1, mediator.sends)
    }

    @Test
    fun `drain gives up at its timeout`() = runTest {
        val mediator = FakeMediator().apply { repeat(1_000) { queue.add(10) } }
        assertFalse(runner(mediator).drain("sync", 1.seconds))
    }

    @Test
    fun `concurrent callers never overlap at the mediator`() = runTest {
        val mediator = FakeMediator()
        val pickups = runner(mediator)
        listOf(
            async { pickups.batch("window") },
            async { pickups.drain("foreground", 20.seconds) },
            async { pickups.batch("tail") },
            async { pickups.drain("sync", 20.seconds) },
        ).awaitAll()
        assertEquals(1, mediator.maxInFlight)
        assertEquals(4, mediator.sends)
    }

    /** The framework over a slow connection: the mediator has deleted the batch, its answer takes [answerMs], handling it [handleMs]. */
    private class SlowMediator(private val answerMs: Long, private val handleMs: Long) {
        val bus = MutableSharedFlow<Any>()
        val handled = mutableListOf<Int>()
        val queue = ArrayDeque((1..5).toList())
        val asked = mutableListOf<Long>()
        lateinit var clock: () -> Long

        suspend fun send() {
            asked += clock()
            val batch = queue.toList()
            queue.clear()
            delay(answerMs)
            bus.emit(AgentEvents.PickupSavedEvent(batch.size))
            for (message in batch) {
                delay(handleMs)
                handled += message
            }
            bus.emit(AgentEvents.PickupEvent(batch.size))
        }
    }

    private fun TestScope.slowRunner(mediator: SlowMediator): PickupRunner {
        mediator.clock = { testScheduler.currentTime }
        return PickupRunner(backgroundScope, send = mediator::send, events = mediator.bus)
    }

    @Test
    fun `an answer that comes after the time limit is still handled`() = runTest {
        val mediator = SlowMediator(answerMs = 25_000, handleMs = 10)
        assertFalse(slowRunner(mediator).drain("sync", 10.seconds))
        assertEquals("sync returns on time", 10_000L, testScheduler.currentTime)
        delay(20_000)
        assertEquals(listOf(1, 2, 3, 4, 5), mediator.handled)
    }

    @Test
    fun `a time limit while messages are handled drops none`() = runTest {
        val mediator = SlowMediator(answerMs = 100, handleMs = 4_000)
        assertFalse(slowRunner(mediator).drain("sync", 10.seconds))
        delay(15_000)
        assertEquals(listOf(1, 2, 3, 4, 5), mediator.handled)
    }

    @Test
    fun `the mediator is asked again only once the last batch is saved`() = runTest {
        val mediator = SlowMediator(answerMs = 12_000, handleMs = 60_000)
        val pickups = slowRunner(mediator)
        pickups.drain("sync", 5.seconds)
        pickups.batch("window")
        // Saved at 12 s; its messages take five minutes more and hold nobody up.
        assertEquals(listOf(0L, 12_000L), mediator.asked)
    }

    @Test
    fun `a pickup that throws counts as failed and does not reach the app`() = runTest {
        val pickups = PickupRunner(backgroundScope, send = { error("the wallet is closed") }, events = MutableSharedFlow())
        assertNull(pickups.batch("window"))
    }
}
