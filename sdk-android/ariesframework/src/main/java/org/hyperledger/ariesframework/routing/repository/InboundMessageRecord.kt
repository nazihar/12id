package org.hyperledger.ariesframework.routing.repository

import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.Serializable
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.Tags
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.routing.InboxStore
import org.hyperledger.ariesframework.storage.BaseRecord
import org.hyperledger.ariesframework.storage.Repository

/** 12id fork change (F15): a message collected from the mediator and not handled yet. */
@Serializable
data class InboundMessageRecord(
    @EncodeDefault
    override var id: String = generateId(),
    override var _tags: Tags? = null,
    @EncodeDefault
    override val createdAt: Instant = Clock.System.now(),
    override var updatedAt: Instant? = null,
    val message: EncryptedMessage,
    val attempts: Int = 0,
    @EncodeDefault
    val nextAttemptAt: Instant = createdAt,
) : BaseRecord() {
    override fun getTags(): Tags = _tags ?: emptyMap()
}

class InboundMessageRepository(agent: Agent) :
    Repository<InboundMessageRecord>(InboundMessageRecord::class, agent), InboxStore
