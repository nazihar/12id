package com.onetwoid.sample

import android.util.Log
import com.onetwoid.sdk.OneTwoId
import indy_vdr_uniffi.openPool
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.OutboundPackage
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.AgentEvents
import org.hyperledger.ariesframework.agent.HttpOutboundTransport
import org.hyperledger.ariesframework.agent.OutboundTransport
import org.hyperledger.ariesframework.agent.WsOutboundTransport
import org.hyperledger.ariesframework.ledger.LedgerService
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Debug-only, for `smoke:sdk-android-dropped`: something goes wrong when the next message reaches the phone and the
 * mediator has already deleted it (`implement/44-android-lost-on-arrival.md`). The SDK has no hook for this, so its
 * agent is reached by reflection.
 */
object ArrivalFaults {
    /** Reserved for documentation (RFC 5737): nothing answers there. */
    private const val NOWHERE = "192.0.2.1"

    private val poolField = LedgerService::class.java.getDeclaredField("pool").apply { isAccessible = true }
    private val httpsField = LedgerService::class.java.getDeclaredField("overHttps").apply { isAccessible = true }
    private var putBack: (() -> Unit)? = null

    private fun agent(): Agent {
        val session = OneTwoId::class.java.getDeclaredField("session").apply { isAccessible = true }.get(OneTwoId)
        return session.javaClass.getDeclaredField("agent").apply { isAccessible = true }.get(session) as Agent
    }

    /** "die": the process ends; "ledger": the ledger cannot be reached until [ledgerBack]; "slow": the mediator's answer takes 25 s. */
    fun arm(app: SampleApp, fault: String) {
        val agent = agent()
        when (fault) {
            "slow" -> agent.setOutboundTransport(SlowMediator(agent))
            "die" -> onNextMessage(app, agent) {
                Log.i(SampleApp.TAG, "stopped with a message in hand")
                Runtime.getRuntime().halt(1)
            }
            "ledger" -> {
                val ledger = agent.ledgerService
                // The way this app reads the ledger: over HTTPS, or through the validators' ports.
                val field = if (httpsField.get(ledger) != null) httpsField else poolField
                val away = if (field === httpsField) proxyNowhere(httpsField.get(ledger)!!) else poolNowhere(app, agent)
                onNextMessage(app, agent) {
                    val real = field.get(ledger)
                    putBack = { field.set(ledger, real) }
                    field.set(ledger, away)
                    Log.i(SampleApp.TAG, "ledger away with a message in hand")
                }
            }
            else -> error("unknown fault $fault")
        }
    }

    fun ledgerBack() {
        requireNotNull(putBack) { "the ledger was not away" }.invoke()
        putBack = null
    }

    /** Validators at an address that never answers, as in a network that blocks the ledger's ports. */
    private fun poolNowhere(app: SampleApp, agent: Agent): Any {
        val nowhere = File(app.cacheDir, "nowhere.txn").apply {
            writeText(File(agent.agentConfig.genesisPath).readText().replace(Regex("\"client_ip\":\\s*\"[^\"]*\""), "\"client_ip\":\"$NOWHERE\""))
        }
        return openPool(nowhere.absolutePath, null, null)
    }

    /** The same reader (the SDK's own HTTP client and timeouts) with a proxy at an address that never answers. */
    private fun proxyNowhere(real: Any): Any {
        val client = real.javaClass.getDeclaredField("client").apply { isAccessible = true }.get(real)
        return real.javaClass.getDeclaredConstructor(OkHttpClient::class.java, String::class.java)
            .apply { isAccessible = true }.newInstance(client, "https://$NOWHERE/")
    }

    /** Runs [block] once a message is saved and before it is handled: the framework waits for the event's collectors. */
    private fun onNextMessage(app: SampleApp, agent: Agent, block: () -> Unit) {
        app.scope.launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) {
            agent.eventBus.events.filterIsInstance<AgentEvents.PickupSavedEvent>().first {
                (it.messageCount > 0).also { hit -> if (hit) block() }
            }
        }
    }

    /** The first pickup the mediator answers with something takes longer than the SDK waits. */
    private class SlowMediator(private val agent: Agent) : OutboundTransport {
        private val http = HttpOutboundTransport(agent)
        private val ws = WsOutboundTransport(agent)
        private val armed = AtomicBoolean(true)

        override suspend fun sendPackage(_package: OutboundPackage) {
            when {
                _package.endpoint.startsWith("ws") -> ws.sendPackage(_package)
                _package.endpoint.contains("//mediator") && armed.getAndSet(false) -> {
                    val body = Json.encodeToString(EncryptedMessage.serializer(), _package.payload).toByteArray()
                    val request = Request.Builder().url(_package.endpoint).post(body.toRequestBody("application/didcomm-envelope-enc".toMediaType())).build()
                    val answer = withContext(Dispatchers.IO) {
                        OkHttpClient.Builder().readTimeout(60, TimeUnit.SECONDS).build().newCall(request).execute().use { it.body?.string().orEmpty() }
                    }
                    Log.i(SampleApp.TAG, "mediator answered; holding it back for 25 s")
                    delay(25_000)
                    agent.receiveMessage(Json.decodeFromString(EncryptedMessage.serializer(), answer))
                }
                else -> http.sendPackage(_package)
            }
        }
    }
}
