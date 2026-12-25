import Foundation

/// Runs `work` while `check` is still being answered. `work` gets a function that waits for the check and must call it before
/// its first effect. The error of a refused check wins over one of the work's.
func whileChecking<T>(
    _ check: @escaping @Sendable () async throws -> Void,
    _ work: (_ checked: @escaping @Sendable () async throws -> Void) async throws -> T) async throws -> T {

    let checking = Task { try await check() }
    do {
        return try await work { try await checking.value }
    } catch {
        try await checking.value
        throw error
    }
}
