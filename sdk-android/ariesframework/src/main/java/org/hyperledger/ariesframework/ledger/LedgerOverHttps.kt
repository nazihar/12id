package org.hyperledger.ariesframework.ledger

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException

/**
 * 12id fork change (F18): one question to the ledger, for both ways to ask it. The library's request goes to the
 * validators' ports; [path] and [times] name the same question at an indy-vdr-proxy.
 */
internal class LedgerQuestion(
    val path: List<String>,
    val times: Map<String, Long> = emptyMap(),
    /** Builds the library's request. Called for each try: a request can be submitted only once. */
    val request: () -> indy_vdr_uniffi.Request,
)

/**
 * 12id fork change (F18): reads the ledger through the platform's indy-vdr-proxy at [baseUrl], for a network whose
 * ports are closed to phones. It answers with the same JSON as the validators. The proxy checks the validators'
 * signatures; the phone trusts the proxy's TLS certificate for that. A false answer can make a proof fail but not
 * pass: the verifier reads the ledger itself.
 */
internal class LedgerOverHttps(private val client: OkHttpClient, baseUrl: String) {
    private val base = baseUrl.toHttpUrlOrNull() ?: throw IllegalArgumentException("Invalid ledger url: $baseUrl")

    suspend fun read(question: LedgerQuestion): String = withContext(Dispatchers.IO) {
        val url = base.newBuilder().apply {
            question.path.forEach { addPathSegment(it) }
            question.times.forEach { (name, time) -> addQueryParameter(name, time.toString()) }
        }.build()
        val (status, body) = try {
            client.newCall(Request.Builder().url(url).header("Accept", "application/json").build()).execute().use {
                it.code to it.body!!.string()
            }
        } catch (e: IOException) {
            throw LedgerUnreachableException("the ledger did not answer: ${e.message}", e)
        }
        when {
            status == 200 -> body
            // The proxy, or the edge before it, could not ask: no consensus, too many requests, a restart, a timeout.
            status == 409 || status == 429 || status >= 500 -> {
                val refusal = IOException("HTTP $status from ${base.host}")
                throw LedgerUnreachableException("the ledger did not answer: ${refusal.message}", refusal)
            }
            else -> throw Exception("Ledger read failed: HTTP $status from ${base.host}: ${body.take(MAX_DETAIL)}")
        }
    }

    private companion object {
        const val MAX_DETAIL = 200
    }
}
