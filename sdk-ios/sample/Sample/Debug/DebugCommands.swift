#if DEBUG
import Foundation
import OneTwoIdSDK
import UIKit

/**
 Debug-only entry points for `infra/smoke/sdk-ios.ts`.

 The script writes `Documents/smoke/<n>.command.json` (`{"name": "CONNECT", "url": "…"}`) into the app's folder in the
 Simulator and posts the Darwin notification `com.onetwoid.sample.command`. The app answers in `<n>.reply.json`. Commands
 waiting when the app starts are run too.
*/
enum DebugCommands {
    private struct Command: Decodable {
        let name: String
        var url: String?
        var seconds: Double?
        var count: Int?
        var when: String?
        var line: String?
    }

    static let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("smoke")
    private static let queue = DispatchQueue(label: "com.onetwoid.sample.commands")
    /// Only used on `queue`.
    private static var started = Set<Int>()
    private static let lock = NSLock()
    private static var fatalLine: String?

    static func start() {
        if ProcessInfo.processInfo.environment["SMOKE_FRESH_INSTALL"] != nil {
            deleteAllData()
        }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        FaultyConnection.install()
        CFNotificationCenterAddObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), nil,
            { _, _, _, _, _ in DebugCommands.runWaiting() },
            "com.onetwoid.sample.command" as CFString, nil, .deliverImmediately)
        runWaiting()
    }

    /// As after a new installation. On an iPhone the script does not reinstall the app (infra/smoke/ios-device.ts).
    private static func deleteAllData() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        for url in [folder, support.appendingPathComponent("OneTwoId")] {
            try? FileManager.default.removeItem(at: url)
        }
        UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier!)
    }

    /// Stops the app at once when the SDK logs the line named by `DIE_AT`, as iOS does without a warning.
    static func onSdkLine(_ message: String) {
        lock.lock()
        defer { lock.unlock() }
        if let line = fatalLine, message.contains(line) {
            DebugLogFile.append("sample stopped at: \(line)")
            _exit(0)
        }
    }

    private static func runWaiting() {
        queue.async {
            let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
            for number in names.filter({ $0.hasSuffix(".command.json") }).compactMap({ Int($0.prefix { $0 != "." }) }).sorted() {
                let reply = folder.appendingPathComponent("\(number).reply.json")
                if !FileManager.default.fileExists(atPath: reply.path), started.insert(number).inserted {
                    Task { await run(folder.appendingPathComponent("\(number).command.json"), reply) }
                }
            }
        }
    }

    private static func run(_ file: URL, _ reply: URL) async {
        var answer: [String: Any]
        do {
            let command = try JSONDecoder().decode(Command.self, from: Data(contentsOf: file))
            var result = [String: Any]()
            try await perform(command, &result)
            answer = try await dump(details: command.name == "STATUS").merging(result) { $1 }
        } catch {
            // The case's name first: `networkUnavailable(underlying: …)`.
            answer = ["error": "\(error)"]
        }
        do {
            try JSONSerialization.data(withJSONObject: answer).write(to: reply, options: .atomic)
        } catch {
            SampleLog.write("reply not written: \(error)")
        }
    }

    private static func perform(_ command: Command, _ result: inout [String: Any]) async throws {
        switch command.name {
        case "DUMP", "STATUS":
            break
        // What an app does when it asks its backend to start an exchange.
        case "EXPECT":
            try OneTwoId.expectMessages(timeout: command.seconds ?? 30)
        case "CONNECT":
            try await OneTwoId.connect(command.url ?? "")
        case "ACCEPT_OFFERS":
            for offer in try await OneTwoId.pendingOffers() {
                try await OneTwoId.acceptOffer(offer.id)
            }
        // Accept again at once when the request could not be sent, as an impatient user does.
        case "ACCEPT_RETRY":
            for offer in try await OneTwoId.pendingOffers() {
                do {
                    try await OneTwoId.acceptOffer(offer.id)
                } catch OneTwoIdError.networkUnavailable {
                    SampleLog.write("accepting again")
                    try await OneTwoId.acceptOffer(offer.id)
                }
            }
        case "ACCEPT_TWICE":
            let id = try await OneTwoId.pendingOffers().first?.id ?? ""
            async let first = outcome { try await OneTwoId.acceptOffer(id) }
            async let second = outcome { try await OneTwoId.acceptOffer(id) }
            result["outcomes"] = await [first, second].sorted()
        case "DECLINE_OFFERS":
            for offer in try await OneTwoId.pendingOffers() {
                try await OneTwoId.declineOffer(offer.id)
            }
        case "RESPOND_PROOFS":
            for request in try await OneTwoId.pendingProofRequests() {
                if let selection = try await OneTwoId.proofRequestOptions(request.id).defaultSelection() {
                    try await OneTwoId.respondToProofRequest(request.id, selection: selection)
                } else {
                    SampleLog.write("no selection for \(request.id)")
                }
            }
        case "DECLINE_PROOFS":
            for request in try await OneTwoId.pendingProofRequests() {
                try await OneTwoId.declineProofRequest(request.id)
            }
        // What the app does when a push arrives; the Simulator does not deliver silent pushes. KEEP_RUNNING asks iOS for time in
        // the background, about as much as a push gives.
        case "PUSH":
            Task { _ = await AppDelegate.collect() }
        case "KEEP_RUNNING":
            await keepRunning()
        // The next messages to an organisation fail: before they are sent, or after they arrived.
        case "DROP":
            FaultyConnection.dropNext(command.count ?? 1, delivered: command.when == "after")
        case "DIE_AT":
            setFatalLine(command.line)
        // The user's wallet data is gone but the SDK's state is still there: the next start uses a spent invitation.
        case "WIPE_WALLET_KEEP_STATE":
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            try FileManager.default.removeItem(at: support.appendingPathComponent("OneTwoId/wallet"))
        default:
            throw OneTwoIdError.invalidConfiguration(detail: "unknown command \(command.name)")
        }
    }

    @MainActor private static var backgroundTask = UIBackgroundTaskIdentifier.invalid

    @MainActor
    private static func keepRunning() {
        backgroundTask = UIApplication.shared.beginBackgroundTask {
            SampleLog.write("background time is over")
            UIApplication.shared.endBackgroundTask(backgroundTask)
        }
    }

    private static func setFatalLine(_ line: String?) {
        lock.lock()
        defer { lock.unlock() }
        fatalLine = line
    }

    private static func outcome(_ action: () async throws -> Void) async -> String {
        do {
            try await action()
            return "sent"
        } catch {
            return "\(error)"
        }
    }

    /// `details`: each credential's revocation status (a ledger read) and each proof request's candidates per group.
    private static func dump(details: Bool) async throws -> [String: Any] {
        switch OneTwoId.state {
        case .uninitialized: return ["state": "uninitialized"]
        case .initializing: return ["state": "initializing"]
        case .failed(let error): return ["state": "failed", "error": "\(error)"]
        case .ready: break
        }
        let credentials = try await OneTwoId.credentials()
        let requests = try await OneTwoId.pendingProofRequests()
        var json: [String: Any] = [
            "state": "ready",
            "inBackground": await UIApplication.shared.applicationState == .background,
            "connections": try await OneTwoId.connections().map { ["id": $0.id, "label": $0.label ?? "", "status": "\($0.status)"] },
            "credentials": credentials.map {
                ["id": $0.id, "credentialDefinitionId": $0.credentialDefinitionId, "attributes": $0.attributes] as [String: Any]
            },
            "offers": try await OneTwoId.pendingOffers().map { ["id": $0.id, "attributes": $0.attributes] as [String: Any] },
            "proofRequests": requests.map { ["id": $0.id, "name": $0.name] }
        ]
        if details {
            var statuses = [String: String]()
            for credential in credentials {
                statuses[credential.id] = "\(try await OneTwoId.credentialStatus(credential.id))"
            }
            var candidates = [String: [String: [String]]]()
            for request in requests {
                candidates[request.id] = try await OneTwoId.proofRequestOptions(request.id).attributeGroups.mapValues { $0.map(\.credentialId) }
            }
            json["statuses"] = statuses
            json["candidates"] = candidates
        }
        return json
    }
}

/// `Documents/smoke/app.log`: the sample's and the SDK's log lines, for the script. It holds message contents.
enum DebugLogFile {
    private static let queue = DispatchQueue(label: "com.onetwoid.sample.log")
    private static let file = DebugCommands.folder.appendingPathComponent("app.log")

    static func append(_ line: String) {
        let text = "\(ISO8601DateFormatter.string(from: Date(), timeZone: TimeZone(identifier: "UTC")!, formatOptions: [.withInternetDateTime, .withFractionalSeconds])) \(line)\n"
        queue.sync {
            if let handle = try? FileHandle(forWritingTo: file) {
                handle.seekToEndOfFile()
                handle.write(Data(text.utf8))
                try? handle.close()
            } else {
                try? FileManager.default.createDirectory(at: DebugCommands.folder, withIntermediateDirectories: true)
                try? Data(text.utf8).write(to: file)
            }
        }
    }
}
#endif
