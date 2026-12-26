package com.onetwoid.reference

import android.app.Application
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.onetwoid.sdk.BiometricOutcome
import com.onetwoid.sdk.Credential
import com.onetwoid.sdk.CredentialOffer
import com.onetwoid.sdk.OneTwoIdException
import com.onetwoid.sdk.ProofRequest
import com.onetwoid.sdk.WalletEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface Screen {
    data object SignIn : Screen
    data class Working(val message: String) : Screen

    /** The organisation uses face checks and needs a photo of this user first. */
    data object Photo : Screen
    data object Home : Screen
    data object ActionForm : Screen

    /** The camera, for the QR code of a page outside the app. */
    data object Scan : Screen

    /** [ask] is set when the request started outside the app; null for one the user started here. */
    data class ActionWaiting(val details: Map<String, String>, val message: String, val ask: Backend.Ask? = null) : Screen
    data class ActionDone(val approved: Boolean, val details: Map<String, String>, val shared: Map<String, String>, val ask: Backend.Ask? = null) : Screen
}

data class Ui(
    val screen: Screen = Screen.SignIn,
    val user: Backend.User? = null,
    val card: Credential? = null,
    /** A credential the organisation wants to give; shown as a dialog until the user answers. */
    val offer: CredentialOffer? = null,
    /** A proof request that waits for the user's approval. */
    val request: ProofRequest? = null,
    val busy: Boolean = false,
    val error: String? = null,
)

/**
 * The two flows of the SDK guide's recipe, started by the app:
 *  - sign-in → connect → the organisation offers a credential → the user accepts it;
 *  - an action → the organisation asks for a proof → the user approves → the backend allows the action.
 * A third way in is [checkForAsk]: the same approval, for a request that started on the bank's website or at its
 * staff, or whose QR code the user scans ([scanned]). Where the organisation requires it, a face check comes before the accept and before the approval.
 */
class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as ReferenceApp
    private val backend = app.backend
    private val wallet = app.wallet
    private val skin = Skins.jubilee

    private val _ui = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = _ui.asStateFlow()

    private var waiting: Job? = null
    private var actionId: String? = null

    /** The last request from outside that was shown. It is not shown again, also if the backend could not be told. */
    private var lastAsk: String? = null

    /** An approval could not be sent, but the organisation may still have received it (see [notSent]). */
    private var approvalInDoubt = false

    init {
        viewModelScope.launch { wallet.events.collect(::onEvent) }
        if (backend.signedIn) setUp()
    }

    fun signIn(name: String, accessCode: String) = task("Sign-in failed") {
        val user = backend.signIn(name.trim(), accessCode.trim())
        _ui.update { it.copy(user = user) }
        setUp()
    }

    /** Opens the wallet and, when it holds no card yet, asks the backend to enrol this user. */
    fun setUp() = task("Could not set up your wallet") {
        show(Screen.Working("Opening your wallet…"))
        wallet.open()
        val user = backend.me()
        _ui.update { it.copy(user = user) }
        refresh()
        if (_ui.value.card != null) return@task show(Screen.Home)
        // First sign-in at an organisation that uses face checks: it needs the user's photo before it issues.
        if (user.photoRequired) return@task show(Screen.Photo)
        // The organisation approves each card before it is sent (12id approval before issuing): Home says so.
        if (user.cardAwaitsApproval || user.cardRejected) return@task show(Screen.Home)

        show(Screen.Working("Connecting to ${skin.organisation}…"))
        val enrolment = backend.enrol()
        // The backend offers the card as soon as 12id tells it the connection is complete.
        if (enrolment.invitationUrl != null) wallet.connect(enrolment.invitationUrl) else wallet.expect(60)
        show(Screen.Working("Waiting for your ${skin.cardTitle} card…"))
        refresh()
        waitForCard()
    }

    /** The photo the user just took becomes their photo on file at the backend; then enrolment goes on. */
    fun submitPhoto(jpeg: ByteArray) = task("Could not save your photo") {
        show(Screen.Working("Saving your photo…"))
        backend.uploadPhoto(jpeg)
        setUp()
    }

    fun acceptOffer(activity: ComponentActivity) = task("Could not accept") {
        val offer = _ui.value.offer ?: return@task
        if (wallet.needsFaceCheck(offer) && !faceCheck(activity, offer.id)) return@task
        _ui.update { it.copy(offer = null, screen = Screen.Working("Receiving your card…")) }
        try {
            wallet.accept(offer)
        } catch (e: OneTwoIdException) {
            if (e.isConnection) return@task notSent(Screen.Home, offer = offer)
            // A second try after the first one arrived: the offer is gone because the card is here.
            refresh()
            if (e is OneTwoIdException.NotFound && _ui.value.card != null) return@task show(Screen.Home)
            throw e
        }
        giveUpAfter(60, "Your card did not arrive. Try again.")
    }

    fun declineOffer() = task("Could not decline") {
        val offer = _ui.value.offer ?: return@task
        waiting?.cancel()
        _ui.update { it.copy(offer = null, screen = Screen.Home) }
        try {
            wallet.decline(offer)
        } catch (e: OneTwoIdException) {
            if (!e.isConnection) throw e
            notSent(Screen.Home, offer = offer)
        }
    }

    fun openActionForm() = show(Screen.ActionForm)

    fun openScanner() = _ui.update { it.copy(screen = Screen.Scan, error = null) }

    /** The scanner read a QR code. False when it is not one of ours: the scanner says so and goes on. */
    fun scanned(text: String): Boolean {
        val code = backend.codeIn(text) ?: return false
        task("Could not open the code") {
            show(Screen.Working("Opening the request…"))
            val ask = backend.scan(code)
            if (ask.type !in skin.asks) {
                actionId = ask.id
                giveUpAction()
                return@task fail("Update the app to use this code.")
            }
            open(ask)
        }
        return true
    }

    fun backHome() {
        waiting?.cancel()
        if (_ui.value.screen is Screen.ActionWaiting) giveUpAction()
        actionId = null
        show(Screen.Home)
    }

    /** Tells the backend that nobody waits for this action any more, so that it accepts the next one. */
    private fun giveUpAction() {
        val id = actionId ?: return
        viewModelScope.launch { runCatching { backend.cancelAction(id) }.onFailure { Log.w(TAG, "cancel", it) } }
    }

    /**
     * Shows a request that started outside the app. The screens call this every few seconds while Home or a
     * result is showing: it asks our own backend, not 12id, so an open app costs 12id nothing. With push, the
     * `wallet.sync_requested` webhook would call it instead.
     */
    suspend fun checkForAsk() {
        val free = _ui.value.let { !it.busy && it.card != null && it.offer == null && (it.screen is Screen.Home || it.screen is Screen.ActionDone) }
        if (!free) return
        val ask = try {
            backend.pendingAsk()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            return // no connection, or a backend without this: the next round tries again
        }
        if (ask == null || ask.id == lastAsk || ask.type !in skin.asks) return
        // The user may have moved on while the backend was answering.
        if (_ui.value.busy || (_ui.value.screen !is Screen.Home && _ui.value.screen !is Screen.ActionDone)) return
        waitingFor(ask)
        task("Could not open the request") { open(ask) }
    }

    private fun waitingFor(ask: Backend.Ask) {
        lastAsk = ask.id
        actionId = ask.id
        approvalInDoubt = false
        _ui.update { it.copy(screen = Screen.ActionWaiting(ask.details, "Opening the request…", ask), request = null, error = null) }
    }

    /** Waits for the proof request that belongs to [ask]; the approval screen follows when it arrives. */
    private suspend fun open(ask: Backend.Ask) {
        waitingFor(ask)
        // Requests from before this one were cancelled or ran out of time; they count for nothing.
        val made = System.currentTimeMillis() / 1_000 - ask.ageSeconds
        for (old in wallet.pendingRequests().filter { it.receivedAtEpochSeconds < made - 2 }) runCatching { wallet.decline(old) }
        wallet.expect()
        refresh()
        giveUpAfter(45, "The request did not arrive. Try again.")
        viewModelScope.launch { followAsk(ask) }
    }

    /** Closes the question when the other side cancels it or its time is over. */
    private suspend fun followAsk(ask: Backend.Ask) {
        while (true) {
            delay(3_000)
            val ui = _ui.value
            if ((ui.screen as? Screen.ActionWaiting)?.ask?.id != ask.id) return
            if (ui.busy || ui.request == null || approvalInDoubt) continue
            val state = runCatching { backend.action(ask.id).state }.getOrNull() ?: continue
            val now = _ui.value
            if (state == "pending" || now.busy || (now.screen as? Screen.ActionWaiting)?.ask?.id != ask.id) continue
            now.request?.let { request -> runCatching { wallet.decline(request) } }
            _ui.update { it.copy(request = null) }
            return fail("The request was cancelled or took too long.")
        }
    }

    /** Asks the backend to start the action and tells the wallet that a proof request is coming. */
    fun startAction(details: Map<String, String>) = task("Could not start") {
        show(Screen.ActionWaiting(details, "Asking ${skin.organisation}…"))
        approvalInDoubt = false
        // A request left over from an earlier attempt would be mistaken for this one.
        wallet.pendingRequests().forEach { wallet.decline(it) }
        _ui.update { it.copy(request = null) }
        actionId = backend.startAction(skin.action.type, details)
        wallet.expect()
        giveUpAfter(45, "No request arrived. Try again.")
    }

    fun approveRequest(activity: ComponentActivity) = task("Could not approve") {
        val request = _ui.value.request ?: return@task
        val screen = _ui.value.screen as? Screen.ActionWaiting ?: return@task
        if (wallet.needsFaceCheck(request)) {
            // Before the camera, not after it: a stopped card cannot answer, whoever is looking.
            if (!wallet.canAnswer(request)) return@task cannotAnswer(request)
            if (!faceCheck(activity, request.id)) return@task
        }
        waiting?.cancel()
        _ui.update { it.copy(request = null, screen = screen.copy(message = "Sending your approval…")) }
        val secondTry = approvalInDoubt
        approvalInDoubt = false
        try {
            if (!wallet.approve(request)) return@task cannotAnswer(request)
        } catch (e: OneTwoIdException) {
            if (e.isConnection) {
                approvalInDoubt = true
                return@task notSent(screen, request = request)
            }
            // A second try after the first one arrived: the request is gone because it is answered.
            if (!(secondTry && e is OneTwoIdException.NotFound)) throw e
        }
        awaitDecision(screen)
    }

    /** The organisation has stopped the card, or it has expired. Declining tells the other side, which would wait on. */
    private suspend fun cannotAnswer(request: ProofRequest) {
        _ui.update { it.copy(request = null) }
        // Declined is an answer already; without one, fail() cancels the action instead.
        runCatching { wallet.decline(request) }.onSuccess { actionId = null }.onFailure { Log.w(TAG, "decline", it) }
        fail("Your card cannot answer this request.")
    }

    /**
     * The proof goes to 12id, which checks it and tells the backend; the app reads the backend's decision. It is
     * usually there within half a second, so the app asks often at first (3 s), then once a second (57 s).
     */
    private suspend fun awaitDecision(screen: Screen.ActionWaiting) {
        val id = actionId ?: return
        repeat(67) { attempt ->
            val result = backend.action(id)
            if (result.state != "pending") return show(Screen.ActionDone(result.state == "approved", screen.details, result.disclosed, screen.ask))
            delay(if (attempt < 10) 300 else 1_000)
        }
        fail("${skin.organisation} did not answer. Try again.")
    }

    fun declineRequest() = task("Could not decline") {
        val request = _ui.value.request ?: return@task
        val screen = _ui.value.screen as? Screen.ActionWaiting
        waiting?.cancel()
        _ui.update { it.copy(request = null, screen = Screen.ActionDone(false, screen?.details.orEmpty(), emptyMap(), screen?.ask)) }
        try {
            wallet.decline(request)
        } catch (e: OneTwoIdException) {
            if (!e.isConnection) throw e
            notSent(screen ?: Screen.Home, request = request)
        }
    }

    /**
     * The connection broke while the user's answer was on its way. The SDK keeps the offer or the request until
     * its answer is sent, so the same question is shown again. The answer may have arrived all the same; the SDK
     * finds out by itself within half a minute, and [onEvent] then moves on without another tap.
     */
    private fun notSent(screen: Screen, offer: CredentialOffer? = null, request: ProofRequest? = null) = _ui.update {
        // Not read from the wallet again: that asks 12id about face checks, which takes long without a connection.
        it.copy(screen = screen, offer = offer, request = request, error = "Your answer could not be sent. Check your connection and try again.")
    }

    /**
     * Runs the organisation's face check for an offer or a proof request. True when it passed; otherwise
     * the dialog stays, with a message, until the attempts run out and the organisation cancels.
     */
    private suspend fun faceCheck(activity: ComponentActivity, exchangeId: String): Boolean {
        val outcome = try {
            wallet.verifyFace(activity, exchangeId)
        } catch (e: OneTwoIdException.BiometricCancelled) {
            _ui.update { it.copy(error = "The face check was not finished.") }
            return false
        }
        return when (outcome) {
            BiometricOutcome.Passed -> true
            is BiometricOutcome.Failed -> {
                refresh()
                _ui.update { it.copy(error = "The face check did not pass. ${outcome.attemptsRemaining} attempts left.") }
                false
            }
            BiometricOutcome.Locked -> {
                refresh()
                fail("The face check did not pass, and ${skin.organisation} cancelled the request.")
                false
            }
        }
    }

    /**
     * Deletes the account: first at the backend (the user's data there and at 12id), then the wallet on this
     * phone, then signs out. The next sign-in is a new customer with a new card. If the backend cannot be
     * reached nothing is deleted, and the user can try again.
     */
    fun deleteAccount() = task("Could not delete your account. Check your connection and try again.") {
        waiting?.cancel()
        try {
            backend.deleteAccount()
        } catch (e: Backend.Refused) {
            // The backend no longer knows this session: the account is already gone, or was never there.
            if (e.code != "not_signed_in") throw e
        }
        runCatching { wallet.reset() }.onFailure { Log.w(TAG, "wallet reset", it) }
        backend.forget()
        actionId = null
        _ui.value = Ui()
    }

    /** Signs out and keeps the wallet: signing in again on this phone needs no new card. */
    fun signOut() {
        waiting?.cancel()
        backend.signOut()
        actionId = null
        _ui.value = Ui()
    }

    fun clearError() = _ui.update { it.copy(error = null) }

    private suspend fun onEvent(event: WalletEvent) {
        when (event) {
            is WalletEvent.OfferReceived, is WalletEvent.ProofRequested -> refresh()
            is WalletEvent.CredentialStored -> {
                waiting?.cancel()
                refresh()
                _ui.update { it.copy(error = null) }
                if (_ui.value.screen is Screen.Working) show(Screen.Home)
            }
            is WalletEvent.ProofSent -> {
                val screen = _ui.value.screen as? Screen.ActionWaiting
                if (!approvalInDoubt || screen == null) return
                approvalInDoubt = false
                _ui.update { it.copy(request = null, error = null, screen = screen.copy(message = "Sending your approval…")) }
                task("Could not approve") { awaitDecision(screen) }
            }
            is WalletEvent.ExchangeFailed -> {
                refresh()
                fail("${skin.organisation} cancelled the request.")
            }
            else -> Unit
        }
    }

    private suspend fun refresh() {
        val card = wallet.card()
        val offer = if (card == null) wallet.pendingOffer() else null
        // A proof request is only shown while an action is waiting for one. Two can be there for a moment, and the
        // wallet cannot tell whose is whose. For an action started here the first one stays: the backend refuses any
        // other until it is decided. For one from outside, the older ones were cancelled and count for nothing.
        val waitingFor = _ui.value.screen as? Screen.ActionWaiting
        val requests = if (waitingFor != null) wallet.pendingRequests() else emptyList()
        val request = if (waitingFor?.ask == null) requests.firstOrNull() else requests.lastOrNull()
        _ui.update { it.copy(card = card, offer = offer, request = request) }
    }

    private fun show(screen: Screen) = _ui.update { it.copy(screen = screen) }

    /** Back to the home screen with a message; from there the user can try again. */
    private fun fail(message: String) {
        waiting?.cancel()
        if (_ui.value.screen is Screen.ActionWaiting) giveUpAction()
        _ui.update { it.copy(error = message, screen = if (backend.signedIn) Screen.Home else Screen.SignIn) }
    }

    /**
     * Waits a minute for the card, asking the backend every 5 seconds whether the organisation holds it for
     * approval; if so, Home says the card is waiting instead of "did not arrive".
     */
    private fun waitForCard() {
        waiting?.cancel()
        waiting = viewModelScope.launch {
            repeat(12) {
                delay(5_000)
                if (_ui.value.offer != null || _ui.value.screen !is Screen.Working) return@launch
                val user = runCatching { backend.me() }.getOrNull() ?: return@repeat
                if (user.cardAwaitsApproval || user.cardRejected) {
                    _ui.update { it.copy(user = user, screen = Screen.Home) }
                    return@launch
                }
            }
            if (_ui.value.screen is Screen.Working && _ui.value.offer == null) fail("Your card did not arrive. Try again.")
        }
    }

    /** Nothing in 12id is instant, and nothing is guaranteed to arrive: every wait has an end. */
    private fun giveUpAfter(seconds: Int, message: String) {
        waiting?.cancel()
        waiting = viewModelScope.launch {
            delay(seconds * 1_000L)
            val screen = _ui.value.screen
            val stillWaiting = screen is Screen.Working || (screen is Screen.ActionWaiting && _ui.value.request == null)
            if (stillWaiting && _ui.value.offer == null) fail(message)
        }
    }

    private fun task(failure: String, block: suspend () -> Unit) {
        viewModelScope.launch {
            _ui.update { it.copy(busy = true, error = null) }
            try {
                block()
            } catch (e: Backend.Refused) {
                Log.w(TAG, failure, e)
                when (e.code) {
                    "wrong_access_code" -> _ui.update { it.copy(error = "That access code is not right.") }
                    "unknown_code" -> fail("This code was used already or has run out. Scan a new one.")
                    // The organisation requires a face check for this and has no photo of the user yet.
                    "photo_required" -> show(Screen.Photo)
                    // The backend no longer knows this session (or this installation): start over.
                    "not_signed_in" -> {
                        backend.forget()
                        _ui.value = Ui(error = "Please sign in again.")
                    }
                    else -> fail("$failure (${e.code}).")
                }
            } catch (e: Exception) {
                Log.w(TAG, failure, e)
                fail("$failure: ${e.message ?: e.javaClass.simpleName}")
            } finally {
                _ui.update { it.copy(busy = false) }
            }
        }
    }

    /** The network's fault, not the answer's: the offer or the request is still pending, and trying again helps. */
    private val OneTwoIdException.isConnection
        get() = this is OneTwoIdException.NetworkUnavailable || this is OneTwoIdException.LedgerUnavailable

    private companion object {
        const val TAG = "reference-app"
    }
}
