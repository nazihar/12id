import Foundation

/// Configuration for ``OneTwoId/initialize(_:)``.
public struct OneTwoIdConfig: Sendable {
    /// The 1·2 iD platform API, e.g. `https://api.12id.com`. Must be https; the Simulator also accepts http, for a
    /// platform on your own machine.
    public var apiBaseUrl: String

    /// Returns this installation's wallet token. Your backend creates it once with `POST /v1/wallets` (installation id as
    /// `Idempotency-Key`) and keeps it. The SDK keeps the token for the life of the process and asks again only when the
    /// platform rejects it; your backend then issues a new one with `POST /v1/wallets/{id}/token`.
    public var walletTokenProvider: @Sendable () async throws -> String

    /// The name issuers and verifiers see for this wallet. It is fixed at first onboarding; later changes are ignored.
    public var label: String

    /// Receives SDK log lines; `nil` logs nothing.
    public var logSink: LogSink?

    /// The lowest level handed to ``logSink``. The default keeps ``LogLevel/debug`` out: debug lines carry proof request
    /// contents, connection records and DID documents, and a sink usually ends up in a crash reporter. Lower it only while
    /// diagnosing, and not in a release build.
    public var minLogLevel: LogLevel

    /// `nil` (the default): the wallet asks the mediator for messages only when it expects one (after
    /// ``OneTwoId/connect(_:)``, ``OneTwoId/acceptOffer(_:)``, ``OneTwoId/respondToProofRequest(_:selection:)`` or
    /// ``OneTwoId/expectMessages(timeout:)``), when the app comes to the foreground, and on ``OneTwoId/sync(timeout:)``
    /// from your push handler. Set it (at least 10 seconds) only if your app has no push and should still show messages
    /// organisations send while it stays open; it then also polls at that interval while the app is in the foreground.
    public var idlePollInterval: TimeInterval?

    /// The minisign public keys the ledger's genesis file must be signed with (one valid signature is enough): the base64
    /// line of a minisign `.pub` file each. The wallet refuses a genesis file that none of them signed, so a compromised
    /// platform cannot point it at another ledger. The default is 1·2 iD's production keys; set it only for another
    /// 1·2 iD environment or for a platform you host yourself.
    public var genesisPublicKeys: [String]

    public init(
        apiBaseUrl: String,
        label: String = "12id wallet",
        logSink: LogSink? = nil,
        minLogLevel: LogLevel = .info,
        idlePollInterval: TimeInterval? = nil,
        genesisPublicKeys: [String]? = nil,
        walletTokenProvider: @escaping @Sendable () async throws -> String) {

        self.apiBaseUrl = apiBaseUrl
        self.walletTokenProvider = walletTokenProvider
        self.label = label
        self.logSink = logSink
        self.minLogLevel = minLogLevel
        self.idlePollInterval = idlePollInterval
        self.genesisPublicKeys = genesisPublicKeys ?? ConfigChecks.productionGenesisPublicKeys
    }
}

/// Log severity passed to a ``LogSink``.
public enum LogLevel: Int, Sendable, Comparable {
    case debug, info, warn, error

    public static func < (lhs: LogLevel, rhs: LogLevel) -> Bool {
        return lhs.rawValue < rhs.rawValue
    }
}

/// Destination for SDK log lines, e.g. a bridge to your own logger. Called on any thread.
public typealias LogSink = @Sendable (_ level: LogLevel, _ message: String, _ error: Error?) -> Void
