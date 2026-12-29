package com.onetwoid.sample

import android.util.Log
import com.onetwoid.sdk.OneTwoId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.hyperledger.ariesframework.EncryptedMessage
import org.hyperledger.ariesframework.OutboundPackage
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.HttpOutboundTransport
import org.hyperledger.ariesframework.agent.OutboundTransport
import org.hyperledger.ariesframework.agent.WsOutboundTransport
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/**
 * Debug-only, for `smoke:sdk-android-dropped`: the connection to an organisation's agent fails for the next
 * [remaining] messages, either before anything is sent or once the agent has the whole message (the phone
 * never hears back). Mediator traffic is untouched. The SDK has no hook for this, so [install] reaches
 * its agent by reflection.
 */
class FaultyTransport private constructor(agent: Agent) : OutboundTransport {
    private val http = HttpOutboundTransport(agent)
    private val ws = WsOutboundTransport(agent)

    override suspend fun sendPackage(_package: OutboundPackage) {
        val toMediator = _package.endpoint.contains("//mediator")
        when {
            !toMediator && remaining.getAndUpdate { if (it > 0) it - 1 else 0 } > 0 ->
                if (delivered) postAndLoseAnswer(_package) else throw IOException("smoke: no connection")
            _package.endpoint.startsWith("ws") -> ws.sendPackage(_package)
            else -> http.sendPackage(_package)
        }
    }

    /** Waits for the agent's answer, so the message has arrived however slow the network is, and then loses it. */
    private suspend fun postAndLoseAnswer(message: OutboundPackage) {
        val body = Json.encodeToString(EncryptedMessage.serializer(), message.payload).toByteArray()
        val request = Request.Builder().url(message.endpoint).post(body.toRequestBody("application/didcomm-envelope-enc".toMediaType())).build()
        val status = withContext(Dispatchers.IO) { OkHttpClient().newCall(request).execute().use { it.code } }
        Log.i(SampleApp.TAG, "answer lost after HTTP $status")
        throw IOException("smoke: the connection broke before the answer")
    }

    companion object {
        private val remaining = AtomicInteger()

        @Volatile private var delivered = false

        fun install(count: Int, delivered: Boolean) {
            val session = OneTwoId::class.java.getDeclaredField("session").apply { isAccessible = true }.get(OneTwoId)
            val agent = session.javaClass.getDeclaredField("agent").apply { isAccessible = true }.get(session) as Agent
            this.delivered = delivered
            remaining.set(count)
            agent.setOutboundTransport(FaultyTransport(agent))
        }
    }
}
