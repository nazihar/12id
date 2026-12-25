package org.hyperledger.ariesframework.proofs

import kotlinx.coroutines.CancellationException
import org.hyperledger.ariesframework.ledger.LedgerUnreachableException

/**
 * 12id fork change (F16): builds a proof, and when that fails, once more after [forget] has dropped everything that was
 * read or prepared before. Without a network there is nothing to read again.
 */
internal suspend fun <T> onceMoreWithFreshData(forget: (Exception) -> Unit, build: suspend () -> T): T = try {
    build()
} catch (e: CancellationException) {
    throw e
} catch (e: LedgerUnreachableException) {
    throw e
} catch (e: Exception) {
    forget(e)
    build()
}
