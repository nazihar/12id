package com.onetwoid.sample

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.onetwoid.sdk.OneTwoId
import com.onetwoid.sdk.OneTwoIdException
import com.onetwoid.sdk.WalletState
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.time.Duration.Companion.seconds

/**
 * Debug-only entry points for `smoke:sdk-android`, driven with
 * `adb shell am broadcast -a com.onetwoid.sample.<ACTION> [--es url <invitation>] [--ei seconds <n>]`.
 * Every action logs one `dump {json}` line the smoke reads from logcat; STATUS adds revocation statuses and proof candidates.
 * `--ez brief true` leaves only the ids: Android cuts a line at about 4,000 characters, which 16 cards reach.
 */
class DebugReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as SampleApp
        val pending = goAsync()
        app.scope.launch {
            try {
                when (intent.action?.substringAfterLast('.')) {
                    "SIMULATE_PUSH" -> SyncWorker.enqueue(context)
                    // What an app does when it asks its backend to start an exchange (on-demand delivery).
                    "EXPECT" -> OneTwoId.expectMessages(intent.getIntExtra("seconds", 30).seconds)
                    "CONNECT" -> OneTwoId.connect(requireNotNull(intent.getStringExtra("url")) { "missing --es url" })
                    "ACCEPT_OFFERS" -> OneTwoId.pendingOffers().forEach { OneTwoId.acceptOffer(it.id) }
                    // Accept again at once when the request could not be sent, as an impatient user does.
                    "ACCEPT_RETRY" -> OneTwoId.pendingOffers().forEach { offer ->
                        try {
                            OneTwoId.acceptOffer(offer.id)
                        } catch (e: OneTwoIdException.NetworkUnavailable) {
                            Log.i(SampleApp.TAG, "accepting again after ${e.message}")
                            OneTwoId.acceptOffer(offer.id)
                        }
                    }
                    "ACCEPT_TWICE" -> coroutineScope {
                        val id = OneTwoId.pendingOffers().first().id
                        val outcomes = List(2) { async { runCatching { OneTwoId.acceptOffer(id) }.exceptionOrNull()?.javaClass?.simpleName ?: "sent" } }.awaitAll()
                        Log.i(SampleApp.TAG, "double tap: ${outcomes.sorted()}")
                    }
                    // The next [count] messages to an organisation fail: before they are sent, or after they arrived.
                    "DROP" -> FaultyTransport.install(intent.getIntExtra("count", 1), delivered = intent.getStringExtra("when") == "after")
                    // implement/44: what happens to the next message that reaches the phone.
                    "ARRIVAL" -> ArrivalFaults.arm(app, requireNotNull(intent.getStringExtra("fault")) { "missing --es fault" })
                    "LEDGER_BACK" -> ArrivalFaults.ledgerBack()
                    "DECLINE_OFFERS" -> OneTwoId.pendingOffers().forEach { OneTwoId.declineOffer(it.id) }
                    "RESPOND_PROOFS" -> OneTwoId.pendingProofRequests().forEach { request ->
                        val selection = OneTwoId.proofRequestOptions(request.id).defaultSelection()
                        if (selection != null) OneTwoId.respondToProofRequest(request.id, selection) else Log.w(SampleApp.TAG, "no selection for ${request.id}")
                    }
                    // As RESPOND_PROOFS, for one request, with a line at each point smoke:sdk-android-speed measures from.
                    "RESPOND_TIMED" -> {
                        val request = OneTwoId.pendingProofRequests().single()
                        Log.i(SampleApp.TAG, "speed tap")
                        val selection = requireNotNull(OneTwoId.proofRequestOptions(request.id).defaultSelection()) { "no card fits" }
                        Log.i(SampleApp.TAG, "speed chosen")
                        OneTwoId.respondToProofRequest(request.id, selection)
                        Log.i(SampleApp.TAG, "speed sent")
                    }
                    "DECLINE_PROOFS" -> OneTwoId.pendingProofRequests().forEach { OneTwoId.declineProofRequest(it.id) }
                    "WIPE_WALLET_KEEP_STATE" -> wipeWalletKeepState(context)
                    // Phase 6: preset the mock capture (same|other|none|not-live) and run every pending face check.
                    // Needs MainActivity in the foreground (am start first): a capture shows UI.
                    "VERIFY_FACES" -> {
                        Captures.mockPreset = intent.getStringExtra("preset")
                        SampleCommands.verifyAll.emit(Unit)
                    }
                    "DUMP", "STATUS" -> Unit
                }
                val dump = if (intent.getBooleanExtra("brief", false)) briefDump() else dump(details = intent.action?.endsWith(".STATUS") == true)
                Log.i(SampleApp.TAG, "dump $dump")
            } catch (e: Exception) {
                Log.e(SampleApp.TAG, "dump {\"error\":\"${e.javaClass.simpleName}: ${e.message}\"}", e)
            } finally {
                pending.finish()
            }
        }
    }

    private suspend fun briefDump(): JSONObject {
        val state = OneTwoId.state.value
        val json = JSONObject().put("state", state.javaClass.simpleName)
        if (state !is WalletState.Ready) return json
        return json
            .put("credentials", JSONArray(OneTwoId.credentials().map { it.id }))
            .put("offers", JSONArray(OneTwoId.pendingOffers().map { it.id }))
            .put("proofRequests", JSONArray(OneTwoId.pendingProofRequests().map { it.id }))
    }

    /** [details]: each credential's revocation status (a ledger read) and each proof request's candidates per group. */
    private suspend fun dump(details: Boolean = false): JSONObject {
        val state = OneTwoId.state.value
        val json = JSONObject().put("state", state.javaClass.simpleName)
        if (state is WalletState.Failed) json.put("error", "${state.error.javaClass.simpleName}: ${state.error.message}")
        if (state !is WalletState.Ready) return json
        if (details) {
            json.put("statuses", JSONObject(OneTwoId.credentials().associate { it.id to OneTwoId.credentialStatus(it.id).name }))
            json.put(
                "candidates",
                JSONObject(
                    OneTwoId.pendingProofRequests().associate { request ->
                        request.id to JSONObject(OneTwoId.proofRequestOptions(request.id).attributeGroups.mapValues { (_, c) -> JSONArray(c.map { it.credentialId }) })
                    },
                ),
            )
        }
        return json
            .put("connections", JSONArray(OneTwoId.connections().map { JSONObject().put("id", it.id).put("label", it.label).put("status", it.status.name) }))
            .put("credentials", JSONArray(OneTwoId.credentials().map { JSONObject().put("id", it.id).put("credentialDefinitionId", it.credentialDefinitionId).put("attributes", JSONObject(it.attributes)) }))
            .put("offers", JSONArray(OneTwoId.pendingOffers().map { JSONObject().put("id", it.id).put("attributes", JSONObject(it.attributes)).put("biometric", it.biometric?.let { b -> JSONObject().put("status", b.status.name).put("attemptsRemaining", b.attemptsRemaining).put("provider", b.provider) }) }))
            .put("proofRequests", JSONArray(OneTwoId.pendingProofRequests().map { JSONObject().put("id", it.id).put("name", it.name).put("biometric", it.biometric?.let { b -> JSONObject().put("status", b.status.name).put("attemptsRemaining", b.attemptsRemaining).put("provider", b.provider) }) }))
    }

    /**
     * Reproduces "the user's wallet data is gone but the SDK state survived" (Phase 3 trap 31): the
     * framework's store and preferences are deleted, the SDK's persisted (spent) invitation is kept.
     * The next initialize must time out on the mediator and recover with a fresh invitation.
     */
    private fun wipeWalletKeepState(context: Context) {
        File(context.filesDir, "wallet").deleteRecursively()
        context.getSharedPreferences("aries-framework-kotlin", Context.MODE_PRIVATE).edit().clear().commit()
        Log.i(SampleApp.TAG, "wallet wiped; SDK state kept. Force-stop and relaunch to reproduce the spent-invitation path")
    }
}
