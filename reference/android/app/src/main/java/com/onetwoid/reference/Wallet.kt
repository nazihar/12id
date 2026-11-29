package com.onetwoid.reference

import android.content.Context
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.compose.ui.graphics.toArgb
import com.onetwoid.sdk.BiometricOutcome
import com.onetwoid.sdk.BiometricStatus
import com.onetwoid.sdk.Credential
import com.onetwoid.sdk.CredentialOffer
import com.onetwoid.sdk.LogLevel
import com.onetwoid.sdk.LogSink
import com.onetwoid.sdk.OneTwoId
import com.onetwoid.sdk.OneTwoIdConfig
import com.onetwoid.sdk.ProofRequest
import com.onetwoid.sdk.WalletEvent
import com.onetwoid.sdk.biometrics.aws.AwsFaceLivenessCapture
import com.onetwoid.sdk.biometrics.prism.PrismFaceCapture
import com.onetwoid.sdk.biometrics.prism.PrismFaceTheme
import kotlinx.coroutines.flow.SharedFlow
import kotlin.time.Duration.Companion.seconds

/**
 * Every use of the 12id SDK in this app. The wallet lives on this phone: its keys and credentials
 * never leave it. Each function below is one SDK call or two; the SDK guide explains them
 * (https://docs.12id.com, "Android SDK").
 */
class Wallet(private val context: Context, private val backend: Backend) {
    private var tokenAsked = false
    private val prism = PrismFaceCapture()

    init {
        // The add-ons that show the camera screen of a face check, one per vendor. Without the one for the
        // organisation's vendor, verifyFace() cannot run; the platform says which one a check needs.
        OneTwoId.registerCapture(AwsFaceLivenessCapture())
        OneTwoId.registerCapture(prism)
    }

    /** Offers, proof requests and results arrive here. */
    val events: SharedFlow<WalletEvent> get() = OneTwoId.events

    /**
     * Opens the wallet; on the first launch it is created and registered with 12id, which takes a few
     * seconds. Safe to call again. The SDK asks for the wallet token when it needs one, and asks a
     * second time only when 12id rejected the first.
     */
    suspend fun open() {
        OneTwoId.initialize(
            context,
            OneTwoIdConfig(
                apiBaseUrl = BuildConfig.PLATFORM_API_URL,
                walletTokenProvider = { backend.walletToken(refresh = tokenAsked).also { tokenAsked = true } },
                label = "Reference app",
                // The genesis file is accepted only when signed with this environment's key (SDK 0.3.0). In 0.3.0
                // the constructor that takes it also needs idlePollInterval named (null: no polling while idle).
                idlePollInterval = null,
                genesisPublicKeys = listOf(BuildConfig.GENESIS_PUBLIC_KEY),
                logSink = LogSink { level, message, error ->
                    when (level) {
                        LogLevel.Debug -> Log.d(TAG, message, error)
                        LogLevel.Info -> Log.i(TAG, message, error)
                        LogLevel.Warn -> Log.w(TAG, message, error)
                        LogLevel.Error -> Log.e(TAG, message, error)
                    }
                },
            ),
        )
    }

    /** Accepts the organisation's invitation, then tells the wallet that its credential offer is on the way. */
    suspend fun connect(invitationUrl: String) {
        OneTwoId.connect(invitationUrl)
        expect(60)
    }

    /**
     * Call this at the moment the app asks its backend for something that makes 12id send a message
     * (an offer, a proof request). The wallet then collects it within a second or two. Without it the
     * message waits for a push or for the app to come to the foreground: the wallet does not poll.
     */
    fun expect(seconds: Int = 30) = OneTwoId.expectMessages(seconds.seconds)

    suspend fun card(): Credential? = OneTwoId.credentials().firstOrNull()

    suspend fun pendingOffer(): CredentialOffer? = OneTwoId.pendingOffers().firstOrNull()

    /** The credential is stored by the SDK when it arrives; WalletEvent.CredentialStored follows. */
    suspend fun accept(offer: CredentialOffer) = OneTwoId.acceptOffer(offer.id)

    suspend fun decline(offer: CredentialOffer) = OneTwoId.declineOffer(offer.id)

    suspend fun pendingRequest(): ProofRequest? = OneTwoId.pendingProofRequests().firstOrNull()

    /**
     * Answers a proof request with the stored credential that matches it. The wallet builds the proof on
     * the phone and reveals only the attributes the request names. Returns false when no credential fits.
     */
    suspend fun approve(request: ProofRequest): Boolean {
        val selection = OneTwoId.proofRequestOptions(request.id).defaultSelection() ?: return false
        OneTwoId.respondToProofRequest(request.id, selection)
        return true
    }

    suspend fun decline(request: ProofRequest) = OneTwoId.declineProofRequest(request.id)

    /**
     * Some organisations require a face check before they issue a credential or accept a proof. The
     * SDK says so on the offer or the request (`biometric`); the check must pass before accepting.
     */
    fun needsFaceCheck(offer: CredentialOffer) = offer.biometric?.status == BiometricStatus.Pending

    fun needsFaceCheck(request: ProofRequest) = request.biometric?.status == BiometricStatus.Pending

    /**
     * Shows the camera screen and returns the organisation's decision. The picture goes to the
     * organisation's own face-check provider; neither the app nor the SDK sees the result's details.
     * Each call uses one of the attempts the organisation allows. Prism's screens take the skin's colours
     * and font (AWS's screens are AWS's own).
     */
    suspend fun verifyFace(activity: ComponentActivity, exchangeId: String, skin: Skin): BiometricOutcome {
        prism.theme = PrismFaceTheme(primary = skin.primary.toArgb(), onPrimary = skin.onPrimary.toArgb(), text = skin.ink.toArgb(), font = skin.font)
        return OneTwoId.verifyFace(activity, exchangeId)
    }

    /** Deletes the wallet and its key. The credentials are gone; the organisation issues them again. */
    suspend fun reset() {
        OneTwoId.reset()
        tokenAsked = false
    }

    private companion object {
        const val TAG = "12id-sdk"
    }
}
