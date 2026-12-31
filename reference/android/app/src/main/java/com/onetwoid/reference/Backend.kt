package com.onetwoid.reference

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.UUID

/**
 * This app's own backend (reference/backend). The app never talks to the 12id platform API itself and
 * never holds an API key: it asks its backend, and the backend asks 12id.
 */
class Backend(context: Context, private val baseUrl: String) {
    private val prefs = context.getSharedPreferences("reference", Context.MODE_PRIVATE)
    private val http = OkHttpClient()

    init {
        // This installation belonged to another backend: up to version 20 the demo ran on staging. Its session and
        // its user mean nothing here, so the app starts again at sign-in, and Wallet.open() deletes the old wallet.
        val known = prefs.getString("backendUrl", null) ?: if (prefs.contains("installationId")) FIRST_BACKEND else baseUrl
        if (known != baseUrl) prefs.edit().clear().putBoolean("oldWallet", true).putString("backendUrl", baseUrl).apply()
        else if (!prefs.contains("backendUrl")) prefs.edit().putString("backendUrl", baseUrl).apply()
    }

    /** The phone still holds a wallet of another 12id environment (see init). True until [oldWalletDeleted]. */
    val hasOldWallet: Boolean get() = prefs.getBoolean("oldWallet", false)

    fun oldWalletDeleted() = prefs.edit().remove("oldWallet").apply()

    class Refused(val status: Int, val code: String) : IOException("backend answered $status $code")

    /**
     * `photoRequired`: the organisation uses face checks and has no photo of this user yet.
     * `credentialState`: where the card is; `awaiting-approval` while a person at the organisation approves it, `rejected` when they did not.
     */
    data class User(val name: String, val memberId: String, val photoRequired: Boolean, val credentialState: String? = null) {
        val cardAwaitsApproval: Boolean get() = credentialState == "awaiting-approval"
        val cardRejected: Boolean get() = credentialState == "rejected"
    }
    data class Enrolment(val connected: Boolean, val invitationUrl: String?)

    /**
     * A request that started outside the app, on the bank's website or at its staff (backend/src/web.ts), and
     * waits for this user. [ageSeconds] is how long ago it was made;
     * [scanned] when this user scanned its QR code, rather than somebody typing their customer ID.
     */
    data class Ask(val id: String, val type: String, val details: Map<String, String>, val ageSeconds: Long, val scanned: Boolean = false)
    data class ActionResult(val id: String, val state: String, val disclosed: Map<String, String>)

    /** Created once per installation and sent to the backend, which creates one 12id wallet for it. */
    private val installationId: String
        get() = prefs.getString("installationId", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("installationId", it).apply()
        }

    val signedIn: Boolean get() = prefs.getString("sessionToken", null) != null

    suspend fun signIn(name: String, accessCode: String): User {
        val json = post("/session", JSONObject().put("name", name).put("accessCode", accessCode).put("installationId", installationId), authenticated = false)
        prefs.edit().putString("sessionToken", json.getString("sessionToken")).apply()
        return user(json.getJSONObject("user"))
    }

    suspend fun me(): User = user(get("/me"))

    /** The user's photo on file: what a face check compares the live face with. It goes to the backend, never into the wallet. */
    suspend fun uploadPhoto(jpeg: ByteArray): User =
        user(post("/photo", JSONObject().put("image", Base64.encodeToString(jpeg, Base64.NO_WRAP))))

    private fun user(json: JSONObject) =
        User(json.getString("name"), json.getString("memberId"), json.optBoolean("photoRequired", false), if (json.isNull("credentialState")) null else json.getString("credentialState"))

    /** `refresh` when the SDK says the previous token was rejected. */
    suspend fun walletToken(refresh: Boolean): String =
        post("/wallet-token", JSONObject().put("refresh", refresh)).getString("walletToken")

    suspend fun enrol(): Enrolment =
        post("/enrol", JSONObject()).let { Enrolment(it.getBoolean("connected"), if (it.isNull("invitationUrl")) null else it.getString("invitationUrl")) }

    suspend fun startAction(type: String, details: Map<String, String>): String =
        post("/actions", JSONObject().put("type", type).put("details", JSONObject(details))).getString("id")

    suspend fun action(id: String): ActionResult = get("/actions/$id").let { json ->
        val disclosed = mutableMapOf<String, String>()
        json.optJSONObject("disclosed")?.let { groups ->
            for (group in groups.keys()) groups.getJSONObject(group).let { values -> for (name in values.keys()) disclosed[name] = values.getString(name) }
        }
        ActionResult(json.getString("id"), json.getString("state"), disclosed)
    }

    /** What waits for this user now, or null. Asked while the app is open (Jubilee.kt); a real app gets a push instead. */
    suspend fun pendingAsk(): Ask? = get("/actions/pending").optJSONObject("action")?.let(::ask)

    /** The code in a scanned QR code, or null when it is not one of this backend's: only those are ever opened. */
    fun codeIn(scanned: String): String? = scanned.removePrefix("$baseUrl/q#").takeIf { it != scanned && it.isNotEmpty() }

    /** Tells the backend that this user scanned a page's code. It sends the proof request, and answers what to ask. */
    suspend fun scan(code: String): Ask = ask(post("/actions/scan", JSONObject().put("code", code)).getJSONObject("action"))

    private fun ask(json: JSONObject): Ask {
        val details = json.getJSONObject("details")
        return Ask(json.getString("id"), json.getString("type"), details.keys().asSequence().associateWith(details::getString), json.getLong("ageSeconds"), json.optBoolean("scanned"))
    }

    /** The user gave up on an action. An approval that still arrives then counts for nothing. */
    suspend fun cancelAction(id: String) {
        post("/actions/$id/cancel", JSONObject())
    }

    /** Deletes the user's account at the backend, which also asks 12id to revoke the wallet and erase the connection. */
    suspend fun deleteAccount() {
        call(Request.Builder().url("$baseUrl/me").delete(), authenticated = true)
    }

    /** Ends the session only. The installation stays, so the next sign-in is the same user, whose wallet already holds the card. */
    fun signOut() {
        prefs.edit().remove("sessionToken").apply()
    }

    /** Forgets this installation: the next sign-in is a new user with a new wallet. */
    fun forget() {
        prefs.edit().remove("sessionToken").remove("installationId").apply()
    }

    private suspend fun get(path: String) = call(Request.Builder().url("$baseUrl$path"), authenticated = true)

    private suspend fun post(path: String, body: JSONObject, authenticated: Boolean = true) =
        call(Request.Builder().url("$baseUrl$path").post(body.toString().toRequestBody("application/json".toMediaType())), authenticated)

    private suspend fun call(request: Request.Builder, authenticated: Boolean): JSONObject = withContext(Dispatchers.IO) {
        if (authenticated) request.header("Authorization", "Bearer ${prefs.getString("sessionToken", null).orEmpty()}")
        http.newCall(request.build()).execute().use { response ->
            val json = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrDefault(JSONObject())
            if (!response.isSuccessful) throw Refused(response.code, json.optString("error", "error"))
            json
        }
    }

    private companion object {
        /** The backend of every version that did not note its backend yet (up to 20). */
        const val FIRST_BACKEND = "https://demo.12id.naziharitsolution.com"
    }
}
