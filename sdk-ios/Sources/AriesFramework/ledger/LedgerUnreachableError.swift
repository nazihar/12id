import Foundation
import IndyVdr

/// 12id fork change (I21): no ledger node answered, so trying again later can help.
public struct LedgerUnreachableError: Error, CustomStringConvertible {
    public let reason: Error

    public var description: String { "the ledger did not answer: \(reason)" }
}

/**
 Runs a ledger read and tells a network failure from an answer that says no. `Resource` means that the `pool` itself has
 stopped working: the read is made once more on the pool that `reopen` returns.
*/
func reachingLedger<P, T>(_ pool: P, reopen: (P) throws -> P, read: (P) async throws -> T) async throws -> T {
    do {
        do {
            return try await read(pool)
        } catch ErrorCode.Resource {
            return try await read(try reopen(pool))
        }
    } catch let error as ErrorCode {
        switch error {
        case .Connection, .PoolTimeout, .PoolNoConsensus, .Resource:
            throw LedgerUnreachableError(reason: error)
        default:
            throw error
        }
    }
}
