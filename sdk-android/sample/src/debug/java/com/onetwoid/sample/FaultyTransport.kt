package com.onetwoid.sample

import com.onetwoid.sdk.OneTwoId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.EventListener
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
 * [remaining] messages, either before anything is sent or right after the whole message is (the agent has it, the
 * phone never hears back). Mediator traffic is untouched. The SDK has no hook for this, so [install] reaches
 * its agent by reflection.
 */
class FaultyTransport private constructor(agent: Agent) : OutboundTransport {
    private val http = HttpOutboundTransport(agent)
    private val ws = WsOutboundTransport(agent)

    override suspend fun sendPackage(_package: OutboundPackage) {
        val toMediator = _package.endpoint.contains("//mediator")
        when {
            !toMediator && remaining.getAndUpdate { if (it > 0) it - 1 else 0 } > 0 ->
                if (delivered) postAndHangUp(_package) else throw IOException("smoke: no connection")
            _package.endpoint.startsWith("ws") -> ws.sendPackage(_package)
            else -> http.sendPackage(_package)
        }
    }

    private suspend fun postAndHangUp(message: OutboundPackage) {
        val hangUp = object : EventListener() {
            override fun requestBodyEnd(call: Call, byteCount: Long) {
                // The body is written; give it a moment to leave the phone, then drop the connection.
                Thread.sleep(50)
                call.cancel()
            }
        }
        val body = Json.encodeToString(EncryptedMessage.serializer(), message.payload).toByteArray()
        val request = Request.Builder().url(message.endpoint).post(body.toRequestBody("application/didcomm-envelope-enc".toMediaType())).build()
        withContext(Dispatchers.IO) { OkHttpClient.Builder().eventListener(hangUp).build().newCall(request).execute().close() }
        throw IOException("smoke: the connection was not dropped in time")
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
