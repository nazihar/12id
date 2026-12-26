package org.hyperledger.ariesframework.routing

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.agent.UnsupportedMessageException
import org.hyperledger.ariesframework.routing.repository.InboundMessageRecord
import org.hyperledger.ariesframework.util.LoggerFactory
import java.util.concurrent.ConcurrentHashMap
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** The storage the inbox needs: `InboundMessageRepository` in the wallet, a fake in tests. */
interface InboxStore {
    suspend fun save(record: InboundMessageRecord)
    suspend fun update(record: InboundMessageRecord)
    suspend fun deleteById(id: String)
    suspend fun getAll(): List<InboundMessageRecord>
}

/**
 * 12id fork change (F15): keeps every message from the mediator until it is handled.
 *
 * The mediator deletes a message when it hands it over. Storing a credential then reads the ledger, so a lost
 * connection, or Android stopping the app at that moment, lost the credential for good. Messages (still encrypted)
 * are saved in the wallet first and deleted once handled. What is left is tried again after a later pickup, with
 * growing pauses, and at the next start; a message that still fails after a week is dropped.
 *
 * Handling must therefore be safe to repeat: `processOffer`, `processCredential` and `processRequest` recognise a
 * message they have already recorded. The iOS fork has the same class (I8).
 */
class MessageInbox(
    private val store: InboxStore,
    private val now: () -> Instant = Clock.System::now,
    private val handle: suspend (EncryptedMessage) -> Unit,
) {
    private val logger = LoggerFactory.getLogger(MessageInbox::class.java)

    /** New messages are handled in the order they came. A retry does not hold them up: it can wait a minute for the ledger. */
    private val order = Mutex()

    /** Records somebody is working on, so none is handled twice at once. */
    private val claimed = ConcurrentHashMap.newKeySet<String>()

    /** Saves the whole batch, calls [onSaved], then handles it in order. One failing message does not stop the others. */
    suspend fun receive(messages: List<EncryptedMessage>, onSaved: suspend () -> Unit = {}) {
        val arrived = now()
        // One millisecond apart, so that a later replay keeps their order.
        val records = messages.mapIndexed { i, message -> InboundMessageRecord(message = message, createdAt = arrived + i.milliseconds) }
        try {
            save(records)
            onSaved()
            order.withLock { records.forEach { process(it) } }
        } finally {
            records.forEach { claimed.remove(it.id) }
        }
    }

    /** Tries the messages left from earlier: those whose pause is over, or [all] of them. */
    suspend fun replay(all: Boolean = false) {
        val waiting = store.getAll().filter { all || it.nextAttemptAt <= now() }.sortedBy { it.createdAt }
        for (record in waiting) {
            if (!claimed.add(record.id)) continue
            try {
                // Another replay may have finished it since the list was read.
                if (store.getAll().any { it.id == record.id && it.attempts == record.attempts }) process(record)
            } finally {
                claimed.remove(record.id)
            }
        }
    }

    /** Nobody else has these messages any more: finish saving them even when the caller gives up. */
    private suspend fun save(records: List<InboundMessageRecord>) = withContext(NonCancellable) {
        for (record in records) {
            claimed.add(record.id)
            try {
                store.save(record)
            } catch (e: Exception) {
                // Still handle it: this is what happened before the inbox existed.
                logger.error("A message could not be saved before handling it: $e")
            }
        }
    }

    private suspend fun process(record: InboundMessageRecord) {
        try {
            handle(record.message)
        } catch (e: UnsupportedMessageException) {
            // It fails the same way every time.
            logger.warn("A message was dropped: ${e.message}")
        } catch (e: Exception) {
            // Cancelled ourselves: the message stays for the next start. A timeout inside the handler is a failure.
            if (e is CancellationException) currentCoroutineContext().ensureActive()
            if (now() - record.createdAt <= MAX_AGE) {
                postpone(record, e)
                return
            }
            logger.error("A message was dropped after a week of failures: $e")
        }
        try {
            withContext(NonCancellable) { store.deleteById(record.id) }
        } catch (e: Exception) {
            logger.warn("A handled message could not be removed from the inbox: $e")
        }
    }

    private suspend fun postpone(record: InboundMessageRecord, error: Exception) {
        val pause = minOf(FIRST_PAUSE * (1 shl minOf(record.attempts, 20)), MAX_PAUSE)
        val attempts = record.attempts + 1
        logger.warn("A message could not be handled (attempt $attempts); it is kept: $error")
        try {
            store.update(record.copy(attempts = attempts, nextAttemptAt = now() + pause))
        } catch (e: Exception) {
            logger.error("A failed message could not be updated in the inbox: $e")
        }
    }

    companion object {
        val MAX_AGE = 7.days
        val FIRST_PAUSE = 5.seconds
        val MAX_PAUSE = 1.hours
    }
}
