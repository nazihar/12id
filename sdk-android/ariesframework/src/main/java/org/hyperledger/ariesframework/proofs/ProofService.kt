package org.hyperledger.ariesframework.proofs

import anoncreds_uniffi.Credential
import anoncreds_uniffi.CredentialDefinition
import anoncreds_uniffi.Presentation
import anoncreds_uniffi.PresentationRequest
import anoncreds_uniffi.Prover
import anoncreds_uniffi.RequestedCredential
import anoncreds_uniffi.RevocationRegistryDefinition
import anoncreds_uniffi.Schema
import anoncreds_uniffi.Verifier
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.hyperledger.ariesframework.AckStatus
import org.hyperledger.ariesframework.InboundMessageContext
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.AgentEvents
import org.hyperledger.ariesframework.agent.MessageSerializer
import org.hyperledger.ariesframework.agent.decorators.Attachment
import org.hyperledger.ariesframework.agent.decorators.ThreadDecorator
import org.hyperledger.ariesframework.connection.repository.ConnectionRecord
import org.hyperledger.ariesframework.problemreports.messages.PresentationProblemReportMessage
import org.hyperledger.ariesframework.proofs.messages.PresentationAckMessage
import org.hyperledger.ariesframework.proofs.messages.PresentationMessage
import org.hyperledger.ariesframework.proofs.messages.RequestPresentationMessage
import org.hyperledger.ariesframework.proofs.models.AutoAcceptProof
import org.hyperledger.ariesframework.proofs.models.IndyCredentialInfo
import org.hyperledger.ariesframework.proofs.models.PartialProof
import org.hyperledger.ariesframework.proofs.models.ProofRequest
import org.hyperledger.ariesframework.proofs.models.ProofState
import org.hyperledger.ariesframework.proofs.models.RequestedAttribute
import org.hyperledger.ariesframework.proofs.models.RequestedCredentials
import org.hyperledger.ariesframework.proofs.models.RequestedPredicate
import org.hyperledger.ariesframework.proofs.models.RetrievedCredentials
import org.hyperledger.ariesframework.proofs.models.RevocationInterval
import org.hyperledger.ariesframework.proofs.repository.ProofExchangeRecord
import org.hyperledger.ariesframework.storage.DidCommMessageRole
import org.hyperledger.ariesframework.util.LoggerFactory
import org.hyperledger.ariesframework.util.concurrentForEach
import org.hyperledger.ariesframework.util.concurrentMap
import org.hyperledger.ariesframework.util.timed

class ProofService(val agent: Agent) {
    private val logger = LoggerFactory.getLogger(ProofService::class.java)

    // 12id fork change (F13): state changes read and write a record as one step.
    private val stateLock = Mutex()

    companion object {
        /**
         * Generates 80-bit numbers that can be used as a nonce for proof request.
         *
         * @return generated number as a string.
         */
        suspend fun generateProofRequestNonce(): String {
            return Verifier().generateNonce()
        }
    }

    /**
     * Creates a new ``RequestPresentationMessage``.
     *
     * @param proofRequest the proof request template.
     * @param connectionRecord the connection for which to create the presentation request.
     * @param comment A comment to include in the presentation request.
     * @param autoAcceptProof whether to automatically accept the presentation.
     * @return the presentation request message and a new proof record for the proof exchange.
     */
    suspend fun createRequest(
        proofRequest: ProofRequest,
        connectionRecord: ConnectionRecord? = null,
        comment: String? = null,
        autoAcceptProof: AutoAcceptProof? = null,
    ): Pair<RequestPresentationMessage, ProofExchangeRecord> {
        connectionRecord?.assertReady()

        val proofRequestJson = Json.encodeToString(proofRequest)
        val attachment = Attachment.fromData(proofRequestJson.toByteArray(), RequestPresentationMessage.INDY_PROOF_REQUEST_ATTACHMENT_ID)
        val message = RequestPresentationMessage(comment, listOf(attachment))

        val proofRecord = ProofExchangeRecord(
            connectionId = connectionRecord?.id ?: "connectionless-proof-request",
            threadId = message.threadId,
            state = ProofState.RequestSent,
            autoAcceptProof = autoAcceptProof,
        )

        agent.didCommMessageRepository.saveAgentMessage(DidCommMessageRole.Sender, message, proofRecord.id)

        agent.proofRepository.save(proofRecord)
        agent.eventBus.publish(AgentEvents.ProofEvent(proofRecord.copy()))

        return Pair(message, proofRecord)
    }

    /**
     * Process a received ``RequestPresentationMessage``. This will not accept the presentation request
     * or send a presentation. It will only create a new, or update the existing proof record with
     * the information from the presentation request message. Use  ``createPresentation(proofRecord:requestedCredentials:comment:)``
     * after calling this method to create a presentation.
     *
     * @param messageContext the message context containing a presentation request message.
     * @return proof record associated with the presentation request message.
     */
    suspend fun processRequest(messageContext: InboundMessageContext): ProofExchangeRecord {
        val proofRequestMessage = MessageSerializer.decodeFromString(messageContext.plaintextMessage)

        val connection = messageContext.assertReadyConnection()
        // 12id fork change (F15): a request that comes again keeps its first record.
        agent.proofRepository.findByThreadAndConnectionId(proofRequestMessage.threadId, connection.id)?.let { return it }
        val proofRecord = ProofExchangeRecord(
            connectionId = connection.id,
            threadId = proofRequestMessage.threadId,
            state = ProofState.RequestReceived,
        )

        agent.didCommMessageRepository.saveAgentMessage(DidCommMessageRole.Receiver, proofRequestMessage, proofRecord.id)

        agent.proofRepository.save(proofRecord)
        agent.eventBus.publish(AgentEvents.ProofEvent(proofRecord.copy()))

        return proofRecord
    }

    /**
     * Create a ``PresentationMessage`` as response to a received presentation request.
     *
     * 12id fork change (F13): the record stays in ``RequestReceived``; call ``markAnswered`` once the message is sent.
     * Calling this again builds a new presentation: the verifier takes only the first one it receives.
     *
     * @param proofRecord the proof record for which to create the presentation.
     * @param requestedCredentials the requested credentials object specifying which credentials to use for the proof.
     * @param comment a comment to include in the presentation.
     * @param beforeAnswer runs when the proof is built and nothing is stored yet; when it throws, the proof is dropped (F16).
     * @return the presentation message and an associated proof record.
     */
    suspend fun createPresentation(
        proofRecord: ProofExchangeRecord,
        requestedCredentials: RequestedCredentials,
        comment: String? = null,
        beforeAnswer: suspend () -> Unit = {},
    ): Pair<PresentationMessage, ProofExchangeRecord> {
        proofRecord.assertState(ProofState.RequestReceived)

        val proofRequestMessageJson = logger.timed("read the request") { agent.didCommMessageRepository.getAgentMessage(proofRecord.id, RequestPresentationMessage.type) }
        val proofRequestMessage = MessageSerializer.decodeFromString(proofRequestMessageJson) as RequestPresentationMessage

        val proof = createProof(proofRequestMessage.indyProofRequest(), requestedCredentials)
        logger.timed("wait for the face-check answer") { beforeAnswer() }

        val attachment = Attachment.fromData(proof, PresentationMessage.INDY_PROOF_ATTACHMENT_ID)
        val presentationMessage = PresentationMessage(comment, listOf(attachment))
        presentationMessage.thread = ThreadDecorator(proofRecord.threadId)

        logger.timed("save the answer") { agent.didCommMessageRepository.saveOrUpdateAgentMessage(DidCommMessageRole.Sender, presentationMessage, proofRecord.id) }

        return Pair(presentationMessage, proofRecord)
    }

    /**
     * Process a received ``PresentationMessage``. This will not accept the presentation
     * or send a presentation acknowledgement. It will only update the existing proof record with
     * the information from the presentation message. Use  ``createAck(proofRecord:)``
     * after calling this method to create a presentation acknowledgement.
     *
     * @param messageContext the message context containing a presentation message.
     * @return proof record associated with the presentation message.
     */
    suspend fun processPresentation(messageContext: InboundMessageContext): ProofExchangeRecord {
        val presentationMessage = MessageSerializer.decodeFromString(messageContext.plaintextMessage) as PresentationMessage

        val proofRecord = agent.proofRepository.getByThreadAndConnectionId(presentationMessage.threadId, null)
        proofRecord.assertState(ProofState.RequestSent)

        val indyProofJson = presentationMessage.indyProof()
        val requestMessageJson = agent.didCommMessageRepository.getAgentMessage(proofRecord.id, RequestPresentationMessage.type)
        val requestMessage = MessageSerializer.decodeFromString(requestMessageJson) as RequestPresentationMessage
        val indyProofRequest = requestMessage.indyProofRequest()

        proofRecord.isVerified = verifyProof(indyProofRequest, indyProofJson)

        agent.didCommMessageRepository.saveAgentMessage(DidCommMessageRole.Receiver, presentationMessage, proofRecord.id)
        updateState(proofRecord, ProofState.PresentationReceived)

        return proofRecord
    }

    /**
     * Create a ``PresentationAckMessage`` as response to a received presentation.
     *
     * @param proofRecord the proof record for which to create the presentation acknowledgement.
     * @return the presentation acknowledgement message and an associated proof record.
     */
    suspend fun createAck(proofRecord: ProofExchangeRecord): Pair<PresentationAckMessage, ProofExchangeRecord> {
        proofRecord.assertState(ProofState.PresentationReceived)

        val ackMessage = PresentationAckMessage(proofRecord.threadId, AckStatus.OK)
        updateState(proofRecord, ProofState.Done)

        return Pair(ackMessage, proofRecord)
    }

    /**
     * Create a ``PresentationProblemReport`` as response to a received presentation request.
     *
     * @param proofRecord the proof record for which to create the presentation acknowledgement.
     * @return the presentation problem report message and an associated proof record.
     */
    suspend fun createPresentationDeclinedProblemReport(proofRecord: ProofExchangeRecord): Pair<PresentationProblemReportMessage, ProofExchangeRecord> {
        proofRecord.assertState(ProofState.RequestReceived)

        val probMessage = PresentationProblemReportMessage(proofRecord.threadId)

        return Pair(probMessage, proofRecord)
    }

    /**
     * Process a received ``PresentationAckMessage``.
     *
     * @param messageContext the message context containing a presentation acknowledgement message.
     * @return proof record associated with the presentation acknowledgement message.
     */
    suspend fun processAck(messageContext: InboundMessageContext): ProofExchangeRecord {
        val ackMessage = MessageSerializer.decodeFromString(messageContext.plaintextMessage)
        val connection = messageContext.assertReadyConnection()

        var proofRecord = agent.proofRepository.getByThreadAndConnectionId(ackMessage.threadId, connection.id)
        // 12id fork change (F13): the verifier can have the presentation although its send failed; its answer settles the request.
        if (
            proofRecord.state == ProofState.RequestReceived &&
            agent.didCommMessageRepository.findAgentMessage(proofRecord.id, PresentationMessage.type) != null
        ) {
            proofRecord = markAnswered(proofRecord.id, ProofState.PresentationSent)
        }
        proofRecord.assertState(ProofState.PresentationSent)

        updateState(proofRecord, ProofState.Done)

        return proofRecord
    }

    /**
     * Create a ``RetrievedCredentials`` object. Given input proof request,
     * use credentials in the wallet to build indy requested credentials object for proof creation.
     *
     * @param proofRequest the proof request to build the requested credentials object from.
     * @return ``RetrievedCredentials`` object.
     */
    suspend fun getRequestedCredentialsForProofRequest(proofRequest: ProofRequest): RetrievedCredentials {
        val retrievedCredentials = RetrievedCredentials()
        val lock = Mutex()

        proofRequest.requestedAttributes.concurrentForEach { (referent, requestedAttribute) ->
            val credentials = agent.anoncredsService.getCredentialsForProofRequest(proofRequest, referent)

            val attributes = credentials.concurrentMap { credentialInfo ->
                val (revoked, deltaTimestamp) = getRevocationStatusForRequestedItem(
                    proofRequest,
                    requestedAttribute.nonRevoked,
                    credentialInfo,
                )

                RequestedAttribute(credentialInfo.referent, deltaTimestamp, true, credentialInfo, revoked)
            }
            lock.withLock {
                retrievedCredentials.requestedAttributes[referent] = attributes
            }
        }

        proofRequest.requestedPredicates.concurrentForEach { (referent, requestedPredicate) ->
            val credentials = agent.anoncredsService.getCredentialsForProofRequest(proofRequest, referent)

            val predicates = credentials.concurrentMap { credentialInfo ->
                val (revoked, deltaTimestamp) = getRevocationStatusForRequestedItem(
                    proofRequest,
                    requestedPredicate.nonRevoked,
                    credentialInfo,
                )

                RequestedPredicate(credentialInfo.referent, deltaTimestamp, credentialInfo, revoked)
            }
            lock.withLock {
                retrievedCredentials.requestedPredicates[referent] = predicates
            }
        }

        return retrievedCredentials
    }

    /**
     * Takes a ``RetrievedCredentials`` object and auto selects credentials in a ``RequestedCredentials`` object.
     *
     * Use the return value of this method as input to ``createPresentation(proofRecord:requestedCredentials:comment:)`` to
     * automatically select credentials for presentation.
     *
     * @param retrievedCredentials the retrieved credentials to auto select from.
     * @return a ``RequestedCredentials`` object.
     */
    suspend fun autoSelectCredentialsForProofRequest(retrievedCredentials: RetrievedCredentials): RequestedCredentials {
        val requestedCredentials = RequestedCredentials()
        retrievedCredentials.requestedAttributes.keys.forEach { attributeName ->
            val attributeArray = retrievedCredentials.requestedAttributes[attributeName]!!

            if (attributeArray.isEmpty()) {
                throw Exception("Cannot find credentials for attribute '$attributeName'.")
            }
            val nonRevokedAttributes = attributeArray.filter { attr ->
                attr.revoked != true
            }
            if (nonRevokedAttributes.isEmpty()) {
                throw Exception("Cannot find non-revoked credentials for attribute '$attributeName'.")
            }
            // 12id fork change (F12): upstream filtered out revoked candidates, then took attributeArray[0] anyway.
            requestedCredentials.requestedAttributes[attributeName] = nonRevokedAttributes[0]
        }

        retrievedCredentials.requestedPredicates.keys.forEach { predicateName ->
            val predicateArray = retrievedCredentials.requestedPredicates[predicateName]!!

            if (predicateArray.isEmpty()) {
                throw Exception("Cannot find credentials for predicate '$predicateName'.")
            }
            val nonRevokedPredicates = predicateArray.filter { pred ->
                pred.revoked != true
            }
            if (nonRevokedPredicates.isEmpty()) {
                throw Exception("Cannot find non-revoked credentials for predicate '$predicateName'.")
            }
            requestedCredentials.requestedPredicates[predicateName] = nonRevokedPredicates[0]
        }

        return requestedCredentials
    }

    /**
     * Verify an indy proof object.
     *
     * @param proofRequest the proof request to use for proof verification.
     * @param proof the proof to verify.
     * @return true if the proof is valid, false otherwise.
     */
    suspend fun verifyProof(proofRequest: String, proof: String): Boolean = coroutineScope {
        logger.debug("verifying proof: $proof")
        val partialProof = Json { ignoreUnknownKeys = true }.decodeFromString<PartialProof>(proof)
        val schemas = async { getSchemas(partialProof.identifiers.map { it.schemaId }.toSet()) }
        val credentialDefinitions = async { getCredentialDefinitions(partialProof.identifiers.map { it.credentialDefinitionId }.toSet()) }
        val revocationRegistryDefinitions =
            async { getRevocationRegistryDefinitions(partialProof.identifiers.mapNotNull { it.revocationRegistryId }.toSet()) }
        val revocationStatusLists = agent.revocationService.getRevocationStatusLists(partialProof, revocationRegistryDefinitions.await())

        return@coroutineScope try {
            Verifier().verifyPresentation(
                Presentation(proof),
                PresentationRequest(proofRequest),
                schemas.await(),
                credentialDefinitions.await(),
                revocationRegistryDefinitions.await(),
                revocationStatusLists,
                null,
            )
        } catch (e: Exception) {
            logger.error("Error verifying proof: $e")
            false
        }
    }

    suspend fun getRevocationStatusForRequestedItem(
        proofRequest: ProofRequest,
        nonRevoked: RevocationInterval?,
        credential: IndyCredentialInfo,
    ): Pair<Boolean?, Int?> {
        val requestNonRevoked = nonRevoked ?: proofRequest.nonRevoked
        val credentialRevocationId = credential.credentialRevocationId
        val revocationRegistryId = credential.revocationRegistryId
        if (requestNonRevoked == null || credentialRevocationId == null || revocationRegistryId == null) {
            return Pair(null, null)
        }

        if (agent.agentConfig.ignoreRevocationCheck) {
            return Pair(false, requestNonRevoked.to)
        }

        return agent.revocationService.getRevocationStatus(credentialRevocationId, revocationRegistryId, requestNonRevoked)
    }

    /** 12id fork change (F16): what [createProof] needs besides the request and the link secret. */
    private class ProofInput(
        val credentials: List<RequestedCredential>,
        val schemas: Map<String, Schema>,
        val credentialDefinitions: Map<String, CredentialDefinition>,
    )

    /**
     * 12id fork change (F16): reads and computes everything a proof from [requestedCredentials] needs, so that
     * [createProof] finds it ready, or waits for what is still running. Builds no proof.
     */
    suspend fun prepareProof(requestedCredentials: RequestedCredentials) {
        gatherInput(requestedCredentials)
    }

    suspend fun createProof(proofRequest: String, requestedCredentials: RequestedCredentials): ByteArray {
        logger.debug("Creating proof with requestedCredentials: ${requestedCredentials.toJsonString()}")
        val linkSecret = logger.timed("read the link secret") { agent.anoncredsService.getLinkSecret(agent.wallet.linkSecretId!!) }

        return onceMoreWithFreshData(
            forget = {
                logger.warn("The proof could not be built; reading everything again: ${it.message}")
                agent.ledgerService.forgetAnswers()
                agent.revocationService.forgetStates()
            },
        ) {
            val input = logger.timed("gather all input") { gatherInput(requestedCredentials) }
            val started = System.nanoTime()
            try {
                val presentation = Prover().createPresentation(
                    PresentationRequest(proofRequest),
                    input.credentials,
                    emptyMap(),
                    linkSecret,
                    input.schemas,
                    input.credentialDefinitions,
                )
                logger.debug("Proof built in ${(System.nanoTime() - started) / 1_000_000} ms")
                logger.timed("write the proof") { presentation.toJson().toByteArray() }
            } catch (e: Exception) {
                throw Exception("Cannot create a proof using the provided credentials. $e")
            }
        }
    }

    // 12id fork change (F16): the tasks return their results. Upstream had them add to shared lists without a lock, so
    // with two credentials one could go missing. The ledger is asked for everything at once.
    private suspend fun gatherInput(requestedCredentials: RequestedCredentials): ProofInput = coroutineScope {
        val credentials = requestedCredentials.getCredentialIdentifiers().concurrentMap { credId ->
            val record = logger.timed("read the card") { agent.credentialRepository.getByCredentialId(credId) }
            credId to logger.timed("parse the card") { Credential(record.credential) }
        }
        val schemas = async { getSchemas(credentials.map { (_, credential) -> credential.schemaId() }.toSet()) }
        val credentialDefinitions = async { getCredentialDefinitions(credentials.map { (_, credential) -> credential.credDefId() }.toSet()) }
        val requested = credentials.concurrentMap { (credId, credential) -> requestedCredential(credId, credential, requestedCredentials) }
        ProofInput(requested, schemas.await(), credentialDefinitions.await())
    }

    private suspend fun requestedCredential(credId: String, credential: Credential, requestedCredentials: RequestedCredentials): RequestedCredential {
        val attributes = requestedCredentials.requestedAttributes.filterValues { it.credentialId == credId }
        val predicates = requestedCredentials.requestedPredicates.filterValues { it.credentialId == credId }
        val timestamp = (attributes.values.mapNotNull { it.timestamp } + predicates.values.mapNotNull { it.timestamp }).maxOrNull()
        return RequestedCredential(
            credential,
            timestamp?.toULong(),
            timestamp?.let { agent.revocationService.createRevocationState(credential, it) },
            attributes.mapValues { it.value.revealed },
            predicates.keys.toList(),
        )
    }

    suspend fun getSchemas(schemaIds: Set<String>): Map<String, Schema> {
        val schemas = mutableMapOf<String, Schema>()
        val lock = Mutex()

        schemaIds.concurrentForEach { schemaId ->
            val (schema, _) = agent.ledgerService.getSchema(schemaId)
            lock.withLock {
                schemas[schemaId] = Schema(schema)
            }
        }

        return schemas
    }

    suspend fun getCredentialDefinitions(credentialDefinitionIds: Set<String>): Map<String, CredentialDefinition> {
        val credentialDefinitions = mutableMapOf<String, CredentialDefinition>()
        val lock = Mutex()

        credentialDefinitionIds.concurrentForEach { credentialDefinitionId ->
            val credentialDefinition = agent.ledgerService.getCredentialDefinition(credentialDefinitionId)
            lock.withLock {
                credentialDefinitions[credentialDefinitionId] = logger.timed("parse the definition") { CredentialDefinition(credentialDefinition) }
            }
        }

        return credentialDefinitions
    }

    suspend fun getRevocationRegistryDefinitions(revocationRegistryIds: Set<String>): Map<String, RevocationRegistryDefinition> {
        val revocationRegistryDefinitions = mutableMapOf<String, RevocationRegistryDefinition>()
        val lock = Mutex()

        revocationRegistryIds.concurrentForEach { revocationRegistryId ->
            val revocationRegistryDefinition = agent.ledgerService.getRevocationRegistryDefinition(revocationRegistryId)
            lock.withLock {
                revocationRegistryDefinitions[revocationRegistryId] = RevocationRegistryDefinition(revocationRegistryDefinition)
            }
        }

        return revocationRegistryDefinitions
    }

    /**
     * 12id fork change (F13): moves a proof request on after its answer was sent, unless it has moved on already (the
     * acknowledgement can arrive before the send returns).
     *
     * @return the record as it is now.
     */
    suspend fun markAnswered(proofRecordId: String, newState: ProofState): ProofExchangeRecord {
        var moved = false
        val proofRecord = stateLock.withLock {
            agent.proofRepository.getById(proofRecordId).also {
                if (it.state == ProofState.RequestReceived) {
                    it.state = newState
                    agent.proofRepository.update(it)
                    moved = true
                }
            }
        }
        if (moved) agent.eventBus.publish(AgentEvents.ProofEvent(proofRecord.copy()))
        return proofRecord
    }

    suspend fun updateState(proofRecord: ProofExchangeRecord, newState: ProofState) {
        stateLock.withLock {
            proofRecord.state = newState
            agent.proofRepository.update(proofRecord)
        }
        agent.eventBus.publish(AgentEvents.ProofEvent(proofRecord.copy()))
    }
}
