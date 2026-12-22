import Foundation

/**
 Stand-in for the customer's own backend. A real app authenticates its user here; the backend then calls the platform's
 `POST /v1/wallets` with the app's installation id as `Idempotency-Key` and returns the wallet token. The app never holds a
 platform API key.
*/
enum CustomerBackend {
    private struct Answer: Decodable {
        let walletToken: String
    }

    /// Created once per installation; a reinstall gets a new id and therefore a new wallet.
    private static var installationId: String {
        let key = "installationId"
        if let id = UserDefaults.standard.string(forKey: key) {
            return id
        }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: key)
        return id
    }

    static func walletToken() async throws -> String {
        guard let url = URL(string: Settings.backendUrl + "/wallet") else {
            throw URLError(.badURL)
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["installationId": installationId])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw URLError(.badServerResponse)
        }
        return try JSONDecoder().decode(Answer.self, from: data).walletToken
    }
}
