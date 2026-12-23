package org.hyperledger.ariesframework.routing

import androidx.test.filters.LargeTest
import kotlinx.coroutines.test.runTest
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.OutboundPackage
import org.hyperledger.ariesframework.TestHelper
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.OutboundTransport
import org.hyperledger.ariesframework.agent.SubjectOutboundTransport
import org.hyperledger.ariesframework.connection.repository.ConnectionRecord
import org.hyperledger.ariesframework.credentials.models.AcceptOfferOptions
import org.hyperledger.ariesframework.credentials.models.AcceptRequestOptions
import org.hyperledger.ariesframework.credentials.models.AutoAcceptCredential
import org.hyperledger.ariesframework.credentials.models.CredentialState
import org.hyperledger.ariesframework.credentials.repository.CredentialExchangeRecord
import org.hyperledger.ariesframework.credentials.v1.CreateOfferOptions
import org.hyperledger.ariesframework.credentials.v1.models.CredentialPreview
import org.hyperledger.ariesframework.ledger.LedgerService
import org.hyperledger.ariesframework.proofs.ProofService
import org.hyperledger.ariesframework.proofs.models.AttributeFilter
import org.hyperledger.ariesframework.proofs.models.ProofAttributeInfo
import org.hyperledger.ariesframework.proofs.models.ProofRequest
import org.hyperledger.ariesframework.routing.repository.InboundMessageRecord
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import kotlin.time.Duration.Companion.seconds

/** 12id fork change (F15), with real wallets: a message collected from the mediator is kept until it is handled, and handling it twice has one effect. */
class KeptMessagesTest {
    /** Faber's way to Alice: everything arrives through her inbox, as from the mediator. */
    private class ToInbox(private val alice: Agent) : OutboundTransport {
        val delivered = mutableListOf<EncryptedMessage>()

        override suspend fun sendPackage(_package: OutboundPackage) {
            delivered += _package.payload
            alice.mediationRecipient.inbox.receive(listOf(_package.payload))
        }
    }

    /** Alice's way to Faber. */
    private class ToFaber(private val delegate: OutboundTransport) : OutboundTransport {
        var failures = 0

        override suspend fun sendPackage(_package: OutboundPackage) {
            if (failures > 0) {
                failures--
                throw IOException("no network")
            }
            delegate.sendPackage(_package)
        }
    }

    private lateinit var faber: Agent
    private lateinit var alice: Agent
    private lateinit var toAlice: ToInbox
    private lateinit var toFaber: ToFaber
    private lateinit var faberConnection: ConnectionRecord
    private lateinit var credDefId: String

    @Before
    fun setUp() = runTest(timeout = 60.seconds) {
        val (agents, connections) = TestHelper.setupCredentialTests()
        faber = agents.first
        alice = agents.second
        faberConnection = connections.first
        credDefId = TestHelper.prepareForIssuance(faber, listOf("name", "age"))
        toAlice = ToInbox(alice)
        toFaber = ToFaber(SubjectOutboundTransport(faber))
        faber.setOutboundTransport(toAlice)
        alice.setOutboundTransport(toFaber)
    }

    @After
    fun tearDown() = runTest {
        faber.reset()
        alice.reset()
    }

    private suspend fun acceptedOffer(): CredentialExchangeRecord {
        val attributes = CredentialPreview.fromDictionary(mapOf("name" to "John", "age" to "99")).attributes
        val sent = faber.credentials.offerCredential(CreateOfferOptions(faberConnection, credDefId, attributes, null, "Offer to Alice"))
        val offer = alice.credentialExchangeRepository.getByThreadAndConnectionId(sent.threadId, null)
        alice.credentials.acceptOffer(AcceptOfferOptions(offer.id, autoAcceptCredential = AutoAcceptCredential.Always))
        return offer
    }

    private suspend fun issue(offer: CredentialExchangeRecord) {
        val issuing = faber.credentialExchangeRepository.getByThreadAndConnectionId(offer.threadId, null)
        faber.credentials.acceptRequest(AcceptRequestOptions(issuing.id))
    }

    private suspend fun state(agent: Agent, offer: CredentialExchangeRecord) =
        agent.credentialExchangeRepository.getByThreadAndConnectionId(offer.threadId, null).state

    /** Takes Alice's ledger pool away, or puts it back; returns the one that was there. */
    private fun swapPool(pool: Any?): Any? {
        val field = LedgerService::class.java.getDeclaredField("pool").apply { isAccessible = true }
        return field.get(alice.ledgerService).also { field.set(alice.ledgerService, pool) }
    }

    @Test @LargeTest
    fun testACredentialThatArrivesWithoutALedgerIsStoredLater() = runTest(timeout = 60.seconds) {
        val offer = acceptedOffer()
        val pool = swapPool(null)
        issue(offer)
        assertEquals(1, alice.inboxRepository.getAll().single().attempts)
        assertEquals(0, alice.credentialRepository.getAll().size)

        swapPool(pool)
        alice.mediationRecipient.inbox.replay(all = true)
        assertEquals(CredentialState.Done, state(alice, offer))
        assertEquals(CredentialState.Done, state(faber, offer))
        assertEquals(1, alice.credentialRepository.getAll().size)
        assertTrue(alice.inboxRepository.getAll().isEmpty())
    }

    @Test @LargeTest
    fun testACredentialStoredJustBeforeTheAppStoppedIsNotStoredTwice() = runTest(timeout = 60.seconds) {
        val offer = acceptedOffer()
        issue(offer)
        val record = alice.credentialExchangeRepository.getById(offer.id)
        // As if the app had stopped between storing the credential and updating its exchange.
        record.credentials.clear()
        record.state = CredentialState.RequestSent
        alice.credentialExchangeRepository.update(record)

        alice.mediationRecipient.inbox.receive(listOf(toAlice.delivered.last()))
        val after = alice.credentialExchangeRepository.getById(offer.id)
        assertEquals(CredentialState.Done, after.state)
        assertEquals(alice.credentialRepository.getAll().map { it.credentialId }, after.credentials.map { it.credentialRecordId })
        assertEquals(1, after.credentials.size)
    }

    @Test @LargeTest
    fun testMessagesHandledTwiceHaveOneEffect() = runTest(timeout = 60.seconds) {
        val offer = acceptedOffer()
        issue(offer)
        val request = ProofRequest(
            nonce = ProofService.generateProofRequestNonce(),
            requestedAttributes = mapOf("name" to ProofAttributeInfo("name", null, null, listOf(AttributeFilter(credentialDefinitionId = credDefId)))),
            requestedPredicates = emptyMap(),
        )
        val sent = faber.proofs.requestProof(faberConnection.id, request)

        // The offer, the credential and the proof request once more, as after a stop halfway.
        for (message in toAlice.delivered.toList()) alice.mediationRecipient.inbox.receive(listOf(message))
        assertEquals(listOf(CredentialState.Done), alice.credentialExchangeRepository.getAll().map { it.state })
        assertEquals(1, alice.credentialRepository.getAll().size)
        assertEquals(listOf(sent.threadId), alice.proofRepository.getAll().map { it.threadId })
        assertTrue(alice.inboxRepository.getAll().isEmpty())
    }

    @Test @LargeTest
    fun testALostAcknowledgementIsSentOnceMore() = runTest(timeout = 60.seconds) {
        val offer = acceptedOffer()
        toFaber.failures = 1
        issue(offer)
        assertEquals(CredentialState.Done, state(faber, offer))
        assertTrue(alice.inboxRepository.getAll().isEmpty())
    }

    @Test @LargeTest
    fun testTheWalletKeepsMessagesAcrossARestart() = runTest(timeout = 60.seconds) {
        val message = EncryptedMessage("p", "i", "c", "t")
        alice.inboxRepository.save(InboundMessageRecord(message = message, attempts = 3))
        alice.wallet.close()
        alice.wallet.initialize()
        val kept = alice.inboxRepository.getAll().single()
        assertEquals(message, kept.message)
        assertEquals(3, kept.attempts)
    }
}
