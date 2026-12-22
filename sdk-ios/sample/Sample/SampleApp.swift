import OneTwoIdSDK
import SwiftUI
import UIKit
import os

/**
 What a customer app does with the SDK: configure it once at launch, hand it a way to get this installation's wallet token,
 and initialise. Everything else is UI.
*/
@main
struct SampleApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            WalletScreen(model: delegate.model)
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    @MainActor private(set) lazy var model = WalletViewModel()
    private let events = EventLog()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        #if DEBUG
        DebugCommands.start()
        #endif
        OneTwoId.addListener(events)
        // Silent pushes need no permission from the user. A real app sends the device token to its backend.
        application.registerForRemoteNotifications()
        Task { await SampleWallet.initialize() }
        return true
    }

    /**
     Collects queued messages after a push: your backend sends one with `content-available` when it receives
     `wallet.sync_requested`. iOS may start the app in the background for it, so the wallet is opened here too.
    */
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {

        guard userInfo["type"] as? String == "wallet.sync_requested" else {
            completionHandler(.noData)
            return
        }
        Task { completionHandler(await AppDelegate.collect()) }
    }

    static func collect() async -> UIBackgroundFetchResult {
        SampleLog.write("push received")
        await SampleWallet.initialize()
        do {
            let result = try await OneTwoId.sync()
            SampleLog.write("sync offers=\(result.offersReceived) proofRequests=\(result.proofRequestsReceived) "
                + "stored=\(result.credentialsStored) drained=\(result.drained)")
            // The SDK checks the mediator again for a while (a message queued right after this push gets no push of its own).
            // iOS suspends the app soon after the push is reported as handled, so wait for those checks.
            await OneTwoId.awaitDelivery()
            return .newData
        } catch {
            SampleLog.write("sync failed: \(error)")
            return .failed
        }
    }
}

enum SampleWallet {
    /// Idempotent; also called from the push path and after `reset()`.
    static func initialize() async {
        do {
            try await OneTwoId.initialize(config())
            SampleLog.write("state=ready")
        } catch {
            SampleLog.write("state=failed \(error)")
        }
    }

    private static func config() -> OneTwoIdConfig {
        var config = OneTwoIdConfig(
            apiBaseUrl: Settings.platformApiUrl,
            label: "12id Sample Wallet",
            logSink: { level, message, error in SampleLog.sdk(level, message, error) },
            // This sample talks to staging, whose genesis file is signed with staging's key.
            genesisPublicKeys: [Settings.genesisPublicKey],
            walletTokenProvider: { try await CustomerBackend.walletToken() })
        #if DEBUG
        config.minLogLevel = .debug
        #endif
        return config
    }
}

/// Set in `Info.plist` from the build settings, e.g. `xcodebuild … SAMPLE_BACKEND_URL=https://…`.
enum Settings {
    static let platformApiUrl = value("PlatformApiUrl")
    static let backendUrl = value("BackendUrl")
    static let genesisPublicKey = value("GenesisPublicKey")

    private static func value(_ key: String) -> String {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String, !value.isEmpty else {
            fatalError("\(key) is missing in Info.plist")
        }
        return value
    }
}

private final class EventLog: WalletListener {
    func onEvent(_ event: WalletEvent) {
        SampleLog.write("event \(event)")
    }
}

enum SampleLog {
    private static let logger = Logger(subsystem: "com.onetwoid.sample", category: "sample")

    static func write(_ line: String) {
        logger.info("\(line, privacy: .public)")
        #if DEBUG
        DebugLogFile.append("sample \(line)")
        #endif
    }

    static func sdk(_ level: LogLevel, _ message: String, _ error: Error?) {
        let line = "\(level) \(message)" + (error.map { " | \($0)" } ?? "")
        // Private by default in Apple's log: debug lines carry the contents of messages.
        logger.info("\(line)")
        #if DEBUG
        DebugLogFile.append("sdk \(line)")
        DebugCommands.onSdkLine(message)
        #endif
    }
}
