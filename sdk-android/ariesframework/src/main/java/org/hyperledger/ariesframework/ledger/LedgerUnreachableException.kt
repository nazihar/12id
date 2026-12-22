package org.hyperledger.ariesframework.ledger

import indy_vdr_uniffi.ErrorCode

/**
 * 12id fork change (F14): the ledger, or the host of a registry's tails file, did not answer. Nothing is wrong with
 * the request: the same call can work once the network is back.
 */
class LedgerUnreachableException(message: String, cause: Throwable) : Exception(message, cause)

/**
 * Runs a ledger read and tells a network failure from an answer that says no. `Resource` means that the [pool] itself
 * has stopped working: the read is made once more on the pool that [reopen] returns.
 * [read] must build its request each time: a request can be submitted only once.
 */
internal suspend fun <P, T> reachingLedger(pool: P, reopen: suspend (P) -> P, read: suspend (P) -> T): T = try {
    try {
        read(pool)
    } catch (e: ErrorCode.Resource) {
        read(reopen(pool))
    }
} catch (e: ErrorCode) {
    when (e) {
        is ErrorCode.Connection, is ErrorCode.PoolTimeout, is ErrorCode.PoolNoConsensus, is ErrorCode.Resource ->
            throw LedgerUnreachableException("the ledger did not answer: ${e.message}", e)
        else -> throw e
    }
}
