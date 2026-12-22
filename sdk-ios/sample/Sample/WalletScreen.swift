import OneTwoIdSDK
import SwiftUI

struct WalletScreen: View {
    @ObservedObject var model: WalletViewModel

    var body: some View {
        VStack(spacing: 0) {
            StatusBar(model: model)
            TabView {
                ConnectTab(model: model)
                    .tabItem { Label("Connect", systemImage: "qrcode") }
                CredentialsTab(credentials: model.credentials)
                    .tabItem { Label("Credentials", systemImage: "person.text.rectangle") }
                    .badge(model.credentials.count)
                OffersTab(model: model)
                    .tabItem { Label("Offers", systemImage: "tray.and.arrow.down") }
                    .badge(model.offers.count)
                ProofsTab(model: model)
                    .tabItem { Label("Proofs", systemImage: "checkmark.shield") }
                    .badge(model.proofRequests.count)
            }
        }
    }
}

private struct StatusBar: View {
    @ObservedObject var model: WalletViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                if case .failed = model.state {
                    Button("Retry") { model.retryInitialize() }
                }
            }
            if let message = model.message {
                Text(message).font(.footnote).foregroundColor(.secondary)
            }
        }
        .padding()
    }

    private var title: String {
        switch model.state {
        case .uninitialized: return "Wallet: not initialised"
        case .initializing: return "Wallet: initialising…"
        case .ready: return "Wallet: ready"
        case .failed(let error): return "Wallet: failed (\(error.localizedDescription))"
        }
    }
}

private struct ConnectTab: View {
    @ObservedObject var model: WalletViewModel
    @State private var invitation = ""
    @State private var isScanning = false

    var body: some View {
        List {
            Section("Invitation") {
                TextField("Invitation URL", text: $invitation)
                    .textInputAutocapitalization(.never)
                    .disableAutocorrection(true)
                Button("Connect") { model.connect(invitation) }
                    .disabled(!model.isReady || invitation.isEmpty)
                Button("Scan QR") { isScanning = true }
                    .disabled(!model.isReady)
            }
            Section("Connections") {
                ForEach(model.connections) { connection in
                    HStack {
                        Text(connection.label ?? "(no label)")
                        Spacer()
                        Text(connection.status == .connected ? "Connected" : "Pending").foregroundColor(.secondary)
                    }
                }
            }
            Section {
                Button("Sync") { model.sync() }.disabled(!model.isReady)
                Button("Reset wallet (credentials are lost)", role: .destructive) { model.reset() }
            }
        }
        .sheet(isPresented: $isScanning) {
            InvitationScanner { url in
                isScanning = false
                invitation = url
                model.connect(url)
            }
        }
    }
}

private struct CredentialsTab: View {
    let credentials: [Credential]

    var body: some View {
        List(credentials) { credential in
            VStack(alignment: .leading, spacing: 4) {
                Text("\(credential.schemaName) v\(credential.schemaVersion)").font(.headline)
                AttributeRows(attributes: credential.attributes)
                if let expiresAt = credential.expiresAt {
                    Text(credential.isExpired() ? "Expired" : "Expires \(AttributeRows.day.string(from: expiresAt))")
                        .font(.footnote).foregroundColor(.secondary)
                }
            }
        }
    }
}

private struct OffersTab: View {
    @ObservedObject var model: WalletViewModel

    var body: some View {
        List(model.offers) { offer in
            VStack(alignment: .leading, spacing: 8) {
                Text("From \(offer.connectionLabel ?? offer.connectionId)").font(.headline)
                AttributeRows(attributes: offer.attributes)
                FaceCheck(requirement: offer.biometric) { model.verifyFace(offer.id) }
                HStack {
                    Button("Accept") { model.acceptOffer(offer.id) }.buttonStyle(.borderedProminent)
                    Button("Decline") { model.declineOffer(offer.id) }.buttonStyle(.bordered)
                }
            }
        }
    }
}

private struct ProofsTab: View {
    @ObservedObject var model: WalletViewModel

    var body: some View {
        List(model.proofRequests) { request in
            let selection = model.proofOptions[request.id]?.defaultSelection()
            VStack(alignment: .leading, spacing: 8) {
                Text("\(request.name) from \(request.connectionLabel ?? request.connectionId)").font(.headline)
                ForEach(request.attributeGroups, id: \.key) { Text("Show: \($0.attributeNames.joined(separator: ", "))") }
                ForEach(request.predicates, id: \.key) { Text("Prove: \($0.attributeName) \($0.comparison) \(String($0.value))") }
                if selection == nil {
                    Text("No matching credential").font(.footnote).foregroundColor(.secondary)
                }
                FaceCheck(requirement: request.biometric) { model.verifyFace(request.id) }
                HStack {
                    Button("Share") { selection.map { model.respondToProof(request.id, $0) } }
                        .buttonStyle(.borderedProminent)
                        .disabled(selection == nil)
                    Button("Decline") { model.declineProof(request.id) }.buttonStyle(.bordered)
                }
            }
        }
    }
}

private struct AttributeRows: View {
    let attributes: [String: String]

    /// A credential is valid until the end of its last day in UTC; in the phone's time zone that can be a day later.
    static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter
    }()

    var body: some View {
        ForEach(attributes.sorted { $0.key < $1.key }, id: \.key) { name, value in
            Text("\(name): \(value)").font(.subheadline)
        }
    }
}

/// Shown on offers and proof requests that need a face check.
private struct FaceCheck: View {
    let requirement: BiometricRequirement?
    let verify: () -> Void

    var body: some View {
        if let requirement = requirement {
            switch requirement.status {
            case .pending:
                Text("Face check required (\(requirement.attemptsRemaining) attempts left)").font(.footnote)
                Button("Verify face", action: verify).buttonStyle(.bordered)
            case .passed:
                Text("Face check passed").font(.footnote)
            case .failed, .expired, .cancelled:
                Text("Face check no longer possible").font(.footnote)
            // A later version of the SDK may add a case.
            @unknown default:
                EmptyView()
            }
        }
    }
}
