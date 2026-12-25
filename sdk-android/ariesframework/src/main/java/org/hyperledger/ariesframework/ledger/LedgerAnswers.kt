package org.hyperledger.ariesframework.ledger

/**
 * 12id fork change (F16): the ledger's answers, each asked for once.
 *
 * A published schema, credential definition or registry definition does not change, so it is kept while the app runs.
 * What a registry said about revocation is kept for the moment it was asked about: a proof request names that moment
 * (`non_revoked.to`), and the verifier checks the proof against the same one, whenever it arrives.
 */
internal class LedgerAnswers {
    private data class Period(val registryId: String, val from: Int, val to: Int)

    private val schemas = SharedReads<String, Pair<String, Int>>(MAX_KEPT)
    private val definitions = SharedReads<String, String>(MAX_KEPT)
    private val deltas = SharedReads<Period, Pair<String, Int>>(MAX_KEPT)

    suspend fun schema(id: String, read: suspend () -> Pair<String, Int>) = schemas.get(id, read)

    /** A credential definition or a revocation registry definition; their ids differ in form. */
    suspend fun definition(id: String, read: suspend () -> String) = definitions.get(id, read)

    /** [read] returns the delta and the time of its last entry. */
    suspend fun delta(registryId: String, from: Int, to: Int, read: suspend () -> Pair<String, Int>): Pair<String, Int> =
        deltas.get(Period(registryId, from, to)) {
            // The proof is built for the time of the last entry, and up to there the registry says the same.
            read().also { deltas.put(Period(registryId, from, it.second), it) }
        }

    fun forget() {
        schemas.forget()
        definitions.forget()
        deltas.forget()
    }

    private companion object {
        const val MAX_KEPT = 64
    }
}
