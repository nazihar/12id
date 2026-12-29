package org.hyperledger.ariesframework.ledger

import anoncreds_uniffi.CredentialDefinition
import anoncreds_uniffi.Issuer
import anoncreds_uniffi.RevocationRegistryDefinition
import anoncreds_uniffi.RevocationRegistryDefinitionPrivate
import anoncreds_uniffi.Schema
import indy_vdr_uniffi.Ledger
import indy_vdr_uniffi.Pool
import indy_vdr_uniffi.Request
import indy_vdr_uniffi.openPool
import indy_vdr_uniffi.setProtocolVersion
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.AgentHttpClient
import org.hyperledger.ariesframework.anoncreds.storage.CredentialDefinitionRecord
import org.hyperledger.ariesframework.anoncreds.storage.RevocationRegistryRecord
import org.hyperledger.ariesframework.proofs.models.RevocationRegistryDelta
import org.hyperledger.ariesframework.proofs.models.RevocationStatusList
import org.hyperledger.ariesframework.util.LoggerFactory
import org.hyperledger.ariesframework.wallet.DidInfo

class SchemaTemplate(val name: String, val version: String, val attributes: List<String>)
class CredentialDefinitionTemplate(
    val schema: String,
    val tag: String,
    val supportRevocation: Boolean,
    val seqNo: Int,
)
class RevocationRegistryDefinitionTemplate(
    val credDefId: String,
    val tag: String,
    val maxCredNum: Int,
    val tailsDirPath: String? = null,
)

class LedgerService(val agent: Agent) {
    private val logger = LoggerFactory.getLogger(LedgerService::class.java)
    @Volatile private var pool: Pool? = null
    private val reopening = Mutex()
    private var overHttps: LedgerOverHttps? = null
    private val answers = LedgerAnswers()
    private val ledger = Ledger()
    private val issuer = Issuer()
    private val jsonIgnoreUnknown = Json { ignoreUnknownKeys = true }

    suspend fun initialize() {
        // 12id fork change (F18): the ports are closed to phones here, so there is no pool to open.
        agent.agentConfig.ledgerReadUrl?.let {
            logger.info("Reading the ledger over HTTPS")
            overHttps = LedgerOverHttps(AgentHttpClient.client, it)
            return
        }
        logger.info("Initializing Pool")
        if (pool != null) {
            logger.warn("Pool already initialized.")
            return
        }

        setProtocolVersion(2)
        pool = open()
    }

    private fun open(): Pool {
        val opened = try {
            openPool(agent.agentConfig.genesisPath, null, null)
        } catch (e: Exception) {
            throw Exception("Pool opening failed: ${e.message}")
        }

        GlobalScope.launch {
            // 12id fork change (F14): without a network this fails, and nobody would catch it. Reads work without it.
            try {
                opened.refresh()
                logger.debug("Pool status after refresh: ${opened.getStatus()}")
            } catch (e: Exception) {
                logger.warn("Pool refresh failed: ${e.message}")
            }
        }
        return opened
    }

    /**
     * 12id fork change (F14): the pool's own network thread can end while the phone is offline, and every later
     * request then fails with `Resource`. Only a new pool helps. The dead one is left to the garbage collector:
     * closing it would wait for that thread, and other reads may still hold it.
     */
    private suspend fun reopen(dead: Pool): Pool = reopening.withLock {
        val current = pool
        if (current != null && current !== dead) return@withLock current
        logger.warn("The ledger pool's network thread has ended; opening the pool again")
        open().also { pool = it }
    }

    suspend fun registerSchema(did: DidInfo, schemaTemplate: SchemaTemplate): String {
        val schema = issuer.createSchema(
            schemaTemplate.name,
            schemaTemplate.version,
            did.did,
            schemaTemplate.attributes,
        )
        val indySchema = mapOf(
            "name" to JsonPrimitive(schemaTemplate.name),
            "version" to JsonPrimitive(schemaTemplate.version),
            "attrNames" to JsonArray(schemaTemplate.attributes.map { JsonPrimitive(it) }),
            "ver" to JsonPrimitive("1.0"),
            "id" to JsonPrimitive(schema.schemaId()),
        )
        val indySchemaJson = Json.encodeToString(indySchema)

        val request = ledger.buildSchemaRequest(did.did, indySchemaJson)
        submitWriteRequest(request, did)

        return schema.schemaId()
    }

    /** 12id fork change (F16): asked once and kept, like the definitions below. */
    suspend fun getSchema(schemaId: String): Pair<String, Int> = answers.schema(schemaId) { readSchema(schemaId) }

    private suspend fun readSchema(schemaId: String): Pair<String, Int> {
        logger.debug("Get Schema with id: $schemaId")
        val res = submitReadRequest(LedgerQuestion(listOf("schema", schemaId)) { ledger.buildGetSchemaRequest(null, schemaId) })
        val response = jsonIgnoreUnknown.decodeFromString<SchemaResponse>(res)
        val seqNo = response.result.seqNo
            ?: throw Exception("Invalid schema response: $res")
        val attrNames = response.result.data.attr_names
            ?: throw Exception("Invalid schema response: $res")

        val issuer = schemaId.split(":")[0]
        val schema = mapOf(
            "name" to JsonPrimitive(response.result.data.name),
            "version" to JsonPrimitive(response.result.data.version),
            "issuerId" to JsonPrimitive(issuer),
            "attrNames" to JsonArray(attrNames.map { JsonPrimitive(it) }),
        )
        val schemaJson = Json.encodeToString(schema)

        return Pair(schemaJson, seqNo)
    }

    suspend fun registerCredentialDefinition(
        did: DidInfo,
        credentialDefinitionTemplate: CredentialDefinitionTemplate,
    ): String {
        val schema = Schema(credentialDefinitionTemplate.schema)
        val credDefTuple = issuer.createCredentialDefinition(
            schema.schemaId(),
            schema,
            credentialDefinitionTemplate.tag,
            did.did,
            credentialDefinitionTemplate.supportRevocation,
        )

        // Indy requires seqNo as schemaId for cred def registration.
        val credDefId = "${did.did}:3:CL:${credentialDefinitionTemplate.seqNo}:${credentialDefinitionTemplate.tag}"
        val indyCredDef = Json.decodeFromString<JsonObject>(credDefTuple.credDef.toJson())
        val credDef = JsonObject(
            indyCredDef.toMutableMap().apply {
                this["id"] = JsonPrimitive(credDefId)
                this["ver"] = JsonPrimitive("1.0")
                this["schemaId"] = JsonPrimitive(credentialDefinitionTemplate.seqNo.toString())
            },
        )
        val credDefJson = Json.encodeToString(credDef)
        val request = ledger.buildCredDefRequest(did.did, credDefJson)
        submitWriteRequest(request, did)

        val record = CredentialDefinitionRecord(
            schemaId = schema.schemaId(),
            credDefId = credDefId,
            credDef = credDefTuple.credDef.toJson(),
            credDefPriv = credDefTuple.credDefPriv.toJson(),
            keyCorrectnessProof = credDefTuple.keyCorrectnessProof.toJson(),
        )
        agent.credentialDefinitionRepository.save(record)

        return credDefId
    }

    suspend fun getCredentialDefinition(id: String): String = answers.definition(id) { readCredentialDefinition(id) }

    private suspend fun readCredentialDefinition(id: String): String {
        logger.debug("Get CredentialDefinition with id: $id")
        val response = submitReadRequest(LedgerQuestion(listOf("cred_def", id)) { ledger.buildGetCredDefRequest(null, id) })
        val json = Json.decodeFromString<JsonObject>(response)
        val result = json.get("result") as JsonObject?
        val data = result?.get("data")
        val tag = result?.get("tag")
        val type = result?.get("signature_type")
        val ref = result?.get("ref")?.jsonPrimitive?.int
        // 12id fork change (F16): for an unknown id the data is null; that must not be kept as an answer.
        if (data == null || data is JsonNull || tag == null || type == null || ref == null) {
            throw Exception("Invalid cred def response")
        }

        val issuer = id.split(":")[0]
        val credDef = mapOf(
            "issuerId" to JsonPrimitive(issuer),
            "schemaId" to JsonPrimitive(ref.toString()),
            "type" to type,
            "tag" to tag,
            "value" to data,
        )

        return Json.encodeToString(credDef)
    }

    suspend fun registerRevocationRegistryDefinition(
        did: DidInfo,
        revRegDefTemplate: RevocationRegistryDefinitionTemplate,
    ): String {
        logger.debug("Registering RevocationRegistryDefinition")
        val credentialDefinitionRecord = agent.credentialDefinitionRepository.getByCredDefId(revRegDefTemplate.credDefId)
        val credDef = CredentialDefinition(credentialDefinitionRecord.credDef)
        val revRegDefTuple = issuer.createRevocationRegistryDef(
            credDef,
            revRegDefTemplate.credDefId,
            revRegDefTemplate.tag,
            revRegDefTemplate.maxCredNum.toUInt(),
            revRegDefTemplate.tailsDirPath,
        )
        val revRegId = revRegDefTuple.revRegDef.revRegId()
        val revocationStatusList = issuer.createRevocationStatusList(
            credDef,
            revRegId,
            revRegDefTuple.revRegDef,
            revRegDefTuple.revRegDefPriv,
            (System.currentTimeMillis() / 1000L).toULong(),
            true,
        )

        val indyRegDef = Json.decodeFromString<JsonObject>(revRegDefTuple.revRegDef.toJson())
        val value = indyRegDef["value"] as JsonObject?
            ?: throw Exception("Invalid RevocationRegistryDefinition. value is missing.")
        val regDef = JsonObject(
            indyRegDef.toMutableMap().apply {
                this["id"] = JsonPrimitive(revRegId)
                this["ver"] = JsonPrimitive("1.0")
                this["value"] = JsonObject(
                    value.toMutableMap().apply {
                        this["issuanceType"] = JsonPrimitive("ISSUANCE_BY_DEFAULT")
                    },
                )
            },
        )
        val regDefJson = Json.encodeToString(regDef)
        val request = ledger.buildRevocRegDefRequest(did.did, regDefJson)
        submitWriteRequest(request, did)

        val statusList = jsonIgnoreUnknown.decodeFromString<RevocationStatusList>(revocationStatusList.toJson())
        val regDelta = RevocationRegistryDelta(
            accum = statusList.currentAccumulator,
        )
        val entryRequest = ledger.buildRevocRegEntryRequest(did.did, revRegId, regDelta.toVersionedJson())
        submitWriteRequest(entryRequest, did)

        val record = RevocationRegistryRecord(
            credDefId = revRegDefTemplate.credDefId,
            revocRegId = revRegId,
            revocRegDef = revRegDefTuple.revRegDef.toJson(),
            revocRegPrivate = revRegDefTuple.revRegDefPriv.toJson(),
            revocStatusList = revocationStatusList.toJson(),
        )
        agent.revocationRegistryRepository.save(record)

        return revRegId
    }

    suspend fun getRevocationRegistryDefinition(id: String): String = answers.definition(id) { readRevocationRegistryDefinition(id) }

    private suspend fun readRevocationRegistryDefinition(id: String): String {
        logger.debug("Get RevocationRegistryDefinition with id: $id")
        val response = submitReadRequest(LedgerQuestion(listOf("rev_reg_def", id)) { ledger.buildGetRevocRegDefRequest(null, id) })
        val json = Json.decodeFromString<JsonObject>(response)
        val result = json["result"] as JsonObject?
            ?: throw Exception("Invalid rev reg def response")
        val indyData = result["data"] as JsonObject?
            ?: throw Exception("Invalid rev reg def response")
        val issuerId = id.split(":")[0]
        val data = JsonObject(
            indyData.toMutableMap().apply {
                this["issuerId"] = JsonPrimitive(issuerId)
            },
        )

        return Json.encodeToString(data)
    }

    /** 12id fork change (F16): kept for [to], the time a proof request names. [fresh] always reads, for the status now. */
    suspend fun getRevocationRegistryDelta(
        id: String,
        to: Int = (System.currentTimeMillis() / 1000L).toInt(),
        from: Int = 0,
        fresh: Boolean = false,
    ): Pair<String, Int> =
        if (fresh) readRevocationRegistryDelta(id, to, from) else answers.delta(id, from, to) { readRevocationRegistryDelta(id, to, from) }

    /** 12id fork change (F16): the next question for anything reads the ledger again. */
    fun forgetAnswers() = answers.forget()

    private suspend fun readRevocationRegistryDelta(id: String, to: Int, from: Int): Pair<String, Int> {
        logger.debug("Get RevocationRegistryDelta with id: $id")
        val question = LedgerQuestion(listOf("rev_reg_delta", id), mapOf("from" to from.toLong(), "to" to to.toLong())) {
            ledger.buildGetRevocRegDeltaRequest(null, id, from.toLong(), to.toLong())
        }
        val res = submitReadRequest(question)
        val response = jsonIgnoreUnknown.decodeFromString<RevRegDeltaResponse>(res)
        val value = response.result.data.value
        val revocationRegistryDelta = RevocationRegistryDelta(
            prevAccum = value.accum_from?.value?.accum,
            accum = value.accum_to.value.accum,
            issued = value.issued,
            revoked = value.revoked,
        )
        val deltaTimestamp = value.accum_to.txnTime

        return Pair(revocationRegistryDelta.toJsonString(), deltaTimestamp)
    }

    suspend fun getRevocationRegistry(id: String, timestamp: Int): Pair<String, Int> {
        logger.debug("Get RevocationRegistry with id: $id, timestamp: $timestamp")
        val question = LedgerQuestion(listOf("rev_reg", id), mapOf("timestamp" to timestamp.toLong())) {
            ledger.buildGetRevocRegRequest(null, id, timestamp.toLong())
        }
        val response = submitReadRequest(question)
        val json = Json.decodeFromString<JsonObject>(response)
        val result = json.get("result") as JsonObject?
        val data = result?.get("data") as JsonObject?
        val value = data?.get("value") as JsonObject?
        val txnTime = result?.get("txnTime")?.jsonPrimitive?.int
        if (value == null || txnTime == null) {
            throw Exception("Invalid rev reg response: $response")
        }

        return Pair(Json.encodeToString(value), txnTime)
    }

    suspend fun revokeCredential(did: DidInfo, credDefId: String, revocationIndex: Int) {
        logger.debug("Revoking credential with index: $revocationIndex")
        val credentialDefinitionRecord = agent.credentialDefinitionRepository.getByCredDefId(credDefId)
        val revocationRecord = agent.revocationRegistryRepository.findByCredDefId(credDefId)
            ?: throw Exception("No revocation registry found for credential definition id: $credDefId")

        val currentStatusList = anoncreds_uniffi.RevocationStatusList(revocationRecord.revocStatusList)
        val revokedStatusList = issuer.updateRevocationStatusList(
            CredentialDefinition(credentialDefinitionRecord.credDef),
            (System.currentTimeMillis() / 1000L).toULong(),
            null,
            listOf(revocationIndex.toUInt()),
            RevocationRegistryDefinition(revocationRecord.revocRegDef),
            RevocationRegistryDefinitionPrivate(revocationRecord.revocRegPrivate),
            currentStatusList,
        )

        val currentList = Json.decodeFromString<RevocationStatusList>(currentStatusList.toJson())
        val revokedList = Json.decodeFromString<RevocationStatusList>(revokedStatusList.toJson())
        val regDelta = RevocationRegistryDelta(
            currentList.currentAccumulator,
            revokedList.currentAccumulator,
            null,
            listOf(revocationIndex),
        )
        logger.debug("RevocationRegistryDelta: ${regDelta.toVersionedJson()}")
        val request = ledger.buildRevocRegEntryRequest(did.did, revocationRecord.revocRegId, regDelta.toVersionedJson())
        submitWriteRequest(request, did)

        revocationRecord.revocStatusList = revokedStatusList.toJson()
        agent.revocationRegistryRepository.update(revocationRecord)
    }

    private fun validateResponse(response: String) {
        val indyResponse = jsonIgnoreUnknown.decodeFromString<IndyResponse>(response)
        if (indyResponse.op != "REPLY") {
            throw Exception("Submit request failed: ${indyResponse.reason ?: "Unknown error"}")
        }
    }

    suspend fun submitWriteRequest(request: Request, did: DidInfo) {
        if (pool == null) {
            throw Exception("Pool is not initialized")
        }

        val signKey = agent.wallet.session!!.fetchKey(did.verkey, false)
            ?: throw Exception("Key not found: ${did.verkey}")
        val signatureData = request.signatureInput().encodeToByteArray()
        val signature = signKey.loadLocalKey().signMessage(signatureData, null)
        request.setSignature(signature)

        val response = pool!!.submitRequest(request)
        validateResponse(response)
    }

    private suspend fun submitReadRequest(question: LedgerQuestion): String {
        val started = System.nanoTime()
        val response = overHttps?.read(question)
            ?: reachingLedger(pool ?: throw Exception("Pool is not initialized"), ::reopen) { it.submitRequest(question.request()) }
        logger.debug("Ledger read answered after ${(System.nanoTime() - started) / 1_000_000} ms")
        validateResponse(response)
        return response
    }

    fun close() {
        logger.warn("Do not call close on LedgerService. It will be auto closed")
    }
}
