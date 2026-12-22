import Foundation

enum ConfigChecks {
    /// 1·2 iD's production genesis signing keys (primary and backup), the default trust anchor. Empty until production's
    /// ledger ceremony generates them; until then every app names its environment's key in `OneTwoIdConfig.genesisPublicKeys`.
    static let productionGenesisPublicKeys = [String]()

    /// The shortest opt-in idle poll: a shorter one would bring back the load on-demand delivery removed.
    static let minIdlePollInterval: TimeInterval = 10

    #if targetEnvironment(simulator)
    static let isSimulator = true
    #else
    static let isSimulator = false
    #endif

    static func check(_ config: OneTwoIdConfig) throws {
        try checkApiBaseUrl(config.apiBaseUrl)
        try checkIdlePollInterval(config.idlePollInterval)
        try checkGenesisPublicKeys(config.genesisPublicKeys)
    }

    /// The wallet token is a bearer credential on every call, so it must not travel in clear.
    static func checkApiBaseUrl(_ apiBaseUrl: String, simulator: Bool = isSimulator) throws {
        let url = URL(string: apiBaseUrl)
        let scheme = url?.scheme?.lowercased()
        if url?.host != nil && (scheme == "https" || (scheme == "http" && simulator)) {
            return
        }
        throw OneTwoIdError.invalidConfiguration(detail: scheme == "http"
            ? "apiBaseUrl '\(apiBaseUrl)' is not https; http is accepted only in the Simulator"
            : "apiBaseUrl '\(apiBaseUrl)' must be an https URL")
    }

    static func checkIdlePollInterval(_ interval: TimeInterval?) throws {
        if let interval = interval, !(interval >= minIdlePollInterval) {
            throw OneTwoIdError.invalidConfiguration(detail: "idlePollInterval \(interval) s is below the minimum of \(minIdlePollInterval) s")
        }
    }

    /// Without a valid key the genesis file cannot be authenticated, so the wallet does not start.
    static func checkGenesisPublicKeys(_ keys: [String]) throws {
        if keys.isEmpty {
            throw OneTwoIdError.invalidConfiguration(
                detail: "genesisPublicKeys is empty: name the minisign public key of your 1·2 iD environment's genesis file")
        }
        for key in keys where MinisignPublicKey(key) == nil {
            throw OneTwoIdError.invalidConfiguration(detail: "genesisPublicKeys: not a minisign public key: \(key)")
        }
    }
}
