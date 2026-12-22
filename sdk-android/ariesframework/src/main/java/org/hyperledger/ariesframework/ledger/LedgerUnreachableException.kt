package org.hyperledger.ariesframework.ledger

import indy_vdr_uniffi.ErrorCode

/**
 * 12id fork change (F14): the ledger, or the host of a registry's tails file, did not answer. Nothing is wrong with
 * the request: the same call can work once the network is back.
 */
class LedgerUnreachableException(message: String, cause: Throwable) : Exception(message, cause)

/** Runs a ledger read and tells a network failure from an answer that says no. */
internal inline fun <T> reachingLedger(read: () -> T): T = try {
    read()
} catch (e: ErrorCode) {
    when (e) {
        is ErrorCode.Connection, is ErrorCode.PoolTimeout, is ErrorCode.PoolNoConsensus ->
            throw LedgerUnreachableException("the ledger did not answer: ${e.message}", e)
        else -> throw e
    }
}
