package com.onetwoid.sdk

/** Every error the SDK reports. Check the subtype to decide how to recover. */
public sealed class OneTwoIdException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /** A call was made before [OneTwoId.initialize] completed. */
    public class NotInitialized : OneTwoIdException("OneTwoId.initialize() has not completed")

    /** The platform rejected the wallet token, also after asking the token provider again. Get a new token from your backend. */
    public class WalletTokenRejected : OneTwoIdException("the platform rejected the wallet token")

    /**
     * The platform, ledger, mediator or an organisation could not be reached, or refused the message. Retry later:
     * an offer or proof request whose answer was not sent is still pending.
     */
    public class NetworkUnavailable(cause: Throwable? = null) : OneTwoIdException("network unavailable", cause)

    /** The platform answered with an unexpected status. */
    public class PlatformError(public val statusCode: Int, detail: String) : OneTwoIdException("platform error $statusCode: $detail")

    /** The URL is not a connection invitation this wallet can accept. */
    public class InvalidInvitation(cause: Throwable? = null) : OneTwoIdException("invalid invitation", cause)

    /** The mediator did not answer. Messages keep queueing there; retry with [OneTwoId.initialize] or [OneTwoId.sync]. */
    public class MediatorUnavailable(cause: Throwable? = null) : OneTwoIdException("the mediator did not answer", cause)

    /** The ledger configuration or genesis file could not be obtained or did not match its checksum. */
    public class LedgerUnavailable(detail: String, cause: Throwable? = null) : OneTwoIdException("ledger unavailable: $detail", cause)

    /** No offer, proof request, credential or connection with that id. */
    public class NotFound(public val id: String) : OneTwoIdException("not found: $id")

    /** The selection does not cover every group of the request, or names a credential that cannot answer it. */
    public class InvalidSelection(detail: String) : OneTwoIdException("invalid selection: $detail")

    /**
     * The wallet exists but its key can no longer be read (e.g. files restored onto another device).
     * The wallet cannot be recovered: call [OneTwoId.reset] and let issuers re-issue credentials.
     */
    public class WalletKeyLost(cause: Throwable? = null) : OneTwoIdException("the wallet key cannot be read", cause)

    /** The organisation requires a face check that has not passed yet. Call [OneTwoId.verifyFace] first. */
    public class BiometricRequired(public val exchangeId: String) : OneTwoIdException("a biometric check is required for $exchangeId")

    /** The face check failed and no attempts are left (or it expired); the organisation cancels the exchange. */
    public class BiometricFailed(public val attemptsRemaining: Int) : OneTwoIdException("the biometric check failed")

    /** The app does not include the capture add-on this organisation's provider needs. */
    public class BiometricCaptureUnavailable(public val provider: String) : OneTwoIdException("no capture add-on registered for $provider")

    /** The user left the capture screen. The attempt may still count. */
    public class BiometricCancelled : OneTwoIdException("the face capture was cancelled")

    /** The [OneTwoIdConfig] cannot be used, e.g. a non-https `apiBaseUrl` in a release build. */
    public class InvalidConfiguration(detail: String) : OneTwoIdException("invalid configuration: $detail")

    /** An unexpected framework failure. */
    public class Internal(detail: String, cause: Throwable? = null) : OneTwoIdException(detail, cause)
}
