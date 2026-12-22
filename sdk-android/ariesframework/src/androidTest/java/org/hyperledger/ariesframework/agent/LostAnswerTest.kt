package org.hyperledger.ariesframework.agent

import androidx.test.filters.LargeTest
import kotlinx.coroutines.test.runTest
import org.hyperledger.ariesframework.AckStatus
import org.hyperledger.ariesframework.OutboundMessage
import org.hyperledger.ariesframework.OutboundPackage
import org.hyperledger.ariesframework.TestHelper
import org.hyperledger.ariesframework.connection.repository.ConnectionRecord
import org.hyperledger.ariesframework.credentials.models.AcceptOfferOptions
import org.hyperledger.ariesframework.credentials.models.AcceptRequestOptions
import org.hyperledger.ariesframework.credentials.models.AutoAcceptCredential
import org.hyperledger.ariesframework.credentials.models.CredentialState
import org.hyperledger.ariesframework.credentials.repository.CredentialExchangeRecord
import org.hyperledger.ariesframework.credentials.v1.CreateOfferOptions
import org.hyperledger.ariesframework.credentials.v1.messages.RequestCredentialMessage
import org.hyperledger.ariesframework.credentials.v1.models.CredentialPreview
import org.hyperledger.ariesframework.proofs.ProofService
import org.hyperledger.ariesframework.proofs.messages.PresentationAckMessage
import org.hyperledger.ariesframework.proofs.models.AttributeFilter
import org.hyperledger.ariesframework.proofs.models.ProofAttributeInfo
import org.hyperledger.ariesframework.proofs.models.ProofRequest
import org.hyperledger.ariesframework.proofs.models.ProofState
import org.hyperledger.ariesframework.proofs.repository.ProofExchangeRecord
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.IOException
import kotlin.time.Duration.Companion.seconds

/** 12id fork change (F13): the holder's answer does not arrive, or arrives while the holder is told that it did not. */
class LostAnswerTest {
    private enum class Fault { None, NotDelivered, AnswerLost }

    /** Alice's way to Faber. */
    private class FaultyTransport(private val delegate: OutboundTransport) : OutboundTransport {
        var fault = Fault.None

        override suspend fun sendPackage(_package: OutboundPackage) {
            val now = fault
            if (now == Fault.NotDelivered) throw IOException("no network")
            delegate.sendPackage(_package)
            if (now == Fault.AnswerLost) throw IOException("timeout")
        }
    }

    private lateinit var faber: Agent
    private lateinit var alice: Agent
    private lateinit var toFaber: FaultyTransport
    private lateinit var faberConnection: ConnectionRecord
    private lateinit var credDefId: String

    @Before
    fun setUp() = runTest(timeout = 60.seconds) {
        val (agents, connections) = TestHelper.setupCredentialTests()
        faber = agents.first
        alice = agents.second
        faberConnection = connections.first
        credDefId = TestHelper.prepareForIssuance(faber, listOf("name", "age"))
        toFaber = FaultyTransport(SubjectOutboundTransport(faber))
        alice.setOutboundTransport(toFaber)
    }

    @After
    fun tearDown() = runTest {
        faber.reset()
        alice.reset()
    }

    private suspend fun offer(): CredentialExchangeRecord {
        val attributes = CredentialPreview.fromDictionary(mapOf("name" to "John", "age" to "99")).attributes
        val sent = faber.credentials.offerCredential(CreateOfferOptions(faberConnection, credDefId, attributes, null, "Offer to Alice"))
        return alice.credentialExchangeRepository.getByThreadAndConnectionId(sent.threadId, null)
    }

    private suspend fun accept(offer: CredentialExchangeRecord) =
        alice.credentials.acceptOffer(AcceptOfferOptions(offer.id, autoAcceptCredential = AutoAcceptCredential.Always))

    private suspend fun issue(offer: CredentialExchangeRecord) {
        val issuing = faber.credentialExchangeRepository.getByThreadAndConnectionId(offer.threadId, null)
        faber.credentials.acceptRequest(AcceptRequestOptions(issuing.id))
    }

    private suspend fun state(offer: CredentialExchangeRecord) = alice.credentialExchangeRepository.getById(offer.id).state

    private suspend fun requestId(agent: Agent, recordId: String) =
        MessageSerializer.decodeFromString(agent.didCommMessageRepository.getAgentMessage(recordId, RequestCredentialMessage.type)).id

    private suspend fun failsWith(fault: Fault, block: suspend () -> Unit) {
        toFaber.fault = fault
        try {
            block()
            fail("the send failed, so the call must fail")
        } catch (e: MessageUndeliverableException) {
            assertTrue(e.cause is IOException)
        } finally {
            toFaber.fault = Fault.None
        }
    }

    @Test @LargeTest
    fun testAnOfferSurvivesAFailedSend() = runTest(timeout = 60.seconds) {
        val offer = offer()
        failsWith(Fault.NotDelivered) { accept(offer) }
        assertEquals(CredentialState.OfferReceived, state(offer))
        val first = requestId(alice, offer.id)

        accept(offer)
        assertEquals(CredentialState.RequestSent, state(offer))
        val issuing = faber.credentialExchangeRepository.getByThreadAndConnectionId(offer.threadId, null)
        assertEquals("the same request is sent again", first, requestId(faber, issuing.id))
        issue(offer)
        assertEquals(CredentialState.Done, state(offer))
        assertEquals(1, alice.credentialRepository.getAll().size)
    }

    @Test @LargeTest
    fun testACredentialForARequestThatSeemedLostIsStoredWithoutARetry() = runTest(timeout = 60.seconds) {
        val offer = offer()
        failsWith(Fault.AnswerLost) { accept(offer) }
        assertEquals(CredentialState.OfferReceived, state(offer))
        issue(offer)
        assertEquals(CredentialState.Done, state(offer))
        assertEquals(1, alice.credentialRepository.getAll().size)
    }

    @Test @LargeTest
    fun testACredentialThatArrivesBeforeTheSendReturnsIsKept() = runTest(timeout = 60.seconds) {
        // Faber issues at once, so the credential is stored inside the send.
        faber.agentConfig.autoAcceptCredential = AutoAcceptCredential.Always
        val offer = offer()
        accept(offer)
        val record = alice.credentialExchangeRepository.getById(offer.id)
        assertEquals(CredentialState.Done, record.state)
        assertEquals(1, record.credentials.size)
    }

    @Test @LargeTest
    fun testAnOfferIsDeclinedAgainAfterAFailedSend() = runTest(timeout = 60.seconds) {
        val offer = offer()
        failsWith(Fault.NotDelivered) { alice.credentials.declineOffer(AcceptOfferOptions(offer.id)) }
        assertEquals(CredentialState.OfferReceived, state(offer))
        alice.credentials.declineOffer(AcceptOfferOptions(offer.id))
        assertEquals(CredentialState.Declined, state(offer))
    }

    private suspend fun proofRequest(): Pair<ProofExchangeRecord, ProofExchangeRecord> {
        val offer = offer()
        accept(offer)
        issue(offer)
        val request = ProofRequest(
            nonce = ProofService.generateProofRequestNonce(),
            requestedAttributes = mapOf("name" to ProofAttributeInfo("name", null, null, listOf(AttributeFilter(credentialDefinitionId = credDefId)))),
            requestedPredicates = emptyMap(),
        )
        val sent = faber.proofs.requestProof(faberConnection.id, request)
        return sent to alice.proofRepository.getByThreadAndConnectionId(sent.threadId, null)
    }

    private suspend fun share(request: ProofExchangeRecord) {
        val options = alice.proofs.getRequestedCredentialsForProofRequest(request.id)
        alice.proofs.acceptRequest(request.id, alice.proofService.autoSelectCredentialsForProofRequest(options))
    }

    @Test @LargeTest
    fun testAProofRequestSurvivesAFailedSend() = runTest(timeout = 60.seconds) {
        val (sent, request) = proofRequest()
        failsWith(Fault.NotDelivered) { share(request) }
        assertEquals(ProofState.RequestReceived, alice.proofRepository.getById(request.id).state)
        share(request)
        assertEquals(ProofState.PresentationSent, alice.proofRepository.getById(request.id).state)
        assertEquals(true, faber.proofRepository.getById(sent.id).isVerified)
    }

    @Test @LargeTest
    fun testAnAcknowledgementSettlesARequestWhoseAnswerSeemedLost() = runTest(timeout = 60.seconds) {
        for (retry in listOf(false, true)) {
            val (sent, request) = proofRequest()
            failsWith(Fault.AnswerLost) { share(request) }
            assertEquals(ProofState.RequestReceived, alice.proofRepository.getById(request.id).state)
            if (retry) share(request)
            faber.proofs.acceptPresentation(sent.id)
            assertEquals(ProofState.Done, alice.proofRepository.getById(request.id).state)
            assertEquals(true, faber.proofRepository.getById(sent.id).isVerified)
        }
    }

    @Test @LargeTest
    fun testARequestThatWasNeverAnsweredIgnoresAnAcknowledgement() = runTest(timeout = 60.seconds) {
        val (sent, request) = proofRequest()
        faber.messageSender.send(
            OutboundMessage(PresentationAckMessage(sent.threadId, AckStatus.OK), faberConnection),
        )
        assertEquals(ProofState.RequestReceived, alice.proofRepository.getById(request.id).state)
    }
}
