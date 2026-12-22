import OneTwoIdSDK
import UIKit

@MainActor
final class WalletViewModel: ObservableObject {
    @Published private(set) var state = OneTwoId.state
    @Published private(set) var connections = [Connection]()
    @Published private(set) var credentials = [Credential]()
    @Published private(set) var offers = [CredentialOffer]()
    @Published private(set) var proofRequests = [ProofRequest]()
    @Published private(set) var proofOptions = [String: ProofRequestOptions]()
    @Published private(set) var message: String?

    var isReady: Bool {
        if case .ready = state { return true }
        return false
    }

    init() {
        Task { [weak self] in
            for await state in OneTwoId.states {
                self?.state = state
                await self?.refresh()
            }
        }
        Task { [weak self] in
            for await _ in OneTwoId.events {
                await self?.refresh()
            }
        }
    }

    func refresh() async {
        guard isReady else { return }
        do {
            let requests = try await OneTwoId.pendingProofRequests()
            var options = [String: ProofRequestOptions]()
            for request in requests {
                options[request.id] = try await OneTwoId.proofRequestOptions(request.id)
            }
            connections = try await OneTwoId.connections()
            credentials = try await OneTwoId.credentials()
            offers = try await OneTwoId.pendingOffers()
            proofRequests = requests
            proofOptions = options
        } catch {
            report(error)
        }
    }

    func connect(_ invitationUrl: String) {
        run("Connecting") {
            try await OneTwoId.connect(invitationUrl.trimmingCharacters(in: .whitespacesAndNewlines))
            return "Connection requested"
        }
    }

    func acceptOffer(_ id: String) {
        run("Accepting offer") {
            try await OneTwoId.acceptOffer(id)
            return "Offer accepted; waiting for the credential"
        }
    }

    func declineOffer(_ id: String) {
        run("Declining offer") {
            try await OneTwoId.declineOffer(id)
            return "Offer declined"
        }
    }

    func respondToProof(_ id: String, _ selection: ProofSelection) {
        run("Sharing proof") {
            try await OneTwoId.respondToProofRequest(id, selection: selection)
            return "Proof shared"
        }
    }

    func declineProof(_ id: String) {
        run("Declining request") {
            try await OneTwoId.declineProofRequest(id)
            return "Request declined"
        }
    }

    /// The organisation requires a face check before accept or share. Needs a capture add-on (`OneTwoId.registerCapture`).
    func verifyFace(_ id: String) {
        run("Checking your face") {
            guard let screen = UIApplication.shared.topViewController else {
                return nil
            }
            switch try await OneTwoId.verifyFace(from: screen, exchangeId: id) {
            case .passed: return "Face check passed; you can continue"
            case .failed(let attemptsRemaining): return "Face check failed; \(attemptsRemaining) attempts left"
            case .locked: return "Face check failed; the organisation will cancel this"
            }
        }
    }

    func sync() {
        run("Syncing") {
            let result = try await OneTwoId.sync()
            return "Synced: \(result.offersReceived) offers, \(result.proofRequestsReceived) requests, \(result.credentialsStored) credentials"
        }
    }

    func reset() {
        run("Resetting") {
            try await OneTwoId.reset()
            await SampleWallet.initialize()
            return "Wallet reset; a new wallet was onboarded"
        }
    }

    func retryInitialize() {
        run("Retrying") {
            await SampleWallet.initialize()
            return nil
        }
    }

    private func run(_ label: String, _ action: @escaping () async throws -> String?) {
        message = label + "…"
        Task {
            do {
                message = try await action()
                await refresh()
            } catch {
                report(error)
            }
        }
    }

    private func report(_ error: Error) {
        if case OneTwoIdError.walletKeyLost = error {
            message = "The wallet key is gone. Reset the wallet."
        } else {
            message = error.localizedDescription
        }
    }
}

private extension UIApplication {
    var topViewController: UIViewController? {
        let scene = connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }
}
