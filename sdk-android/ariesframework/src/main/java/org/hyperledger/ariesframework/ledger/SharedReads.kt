package org.hyperledger.ariesframework.ledger

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async

/**
 * 12id fork change (F16): reads each thing once. Equal questions at the same moment share one read, and its answer is
 * kept for the next ones, in memory only and at most [maxKept] of them (the least recently used goes first). A read
 * that fails is not kept: everyone waiting for it gets the error, and the next question reads again.
 *
 * A read runs in a scope of its own, so a caller that gives up does not take it away from the others.
 */
internal class SharedReads<K : Any, V>(private val maxKept: Int) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val reads = LinkedHashMap<K, Deferred<V>>(16, 0.75f, true)

    suspend fun get(key: K, read: suspend () -> V): V {
        val answer = synchronized(reads) {
            reads[key] ?: start(key, read).also {
                reads[key] = it
                if (reads.size > maxKept) reads.remove(reads.keys.first())
            }
        }
        answer.start()
        return answer.await()
    }

    /** Keeps [value] under a [key] it also answers. */
    fun put(key: K, value: V) = synchronized(reads) {
        if (key !in reads) {
            reads[key] = scope.async(start = CoroutineStart.UNDISPATCHED) { value }
            if (reads.size > maxKept) reads.remove(reads.keys.first())
        }
    }

    /** The next question for anything reads again. */
    fun forget() = synchronized(reads) { reads.clear() }

    private fun start(key: K, read: suspend () -> V): Deferred<V> {
        lateinit var own: Deferred<V>
        own = scope.async(start = CoroutineStart.LAZY) {
            try {
                read()
            } catch (e: Throwable) {
                // Before the error is delivered, so whoever tries again after it finds nothing here.
                synchronized(reads) { if (reads[key] === own) reads.remove(key) }
                throw e
            }
        }
        return own
    }
}
