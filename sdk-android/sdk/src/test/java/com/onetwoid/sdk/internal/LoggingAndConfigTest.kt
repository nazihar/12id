package com.onetwoid.sdk.internal

import com.onetwoid.sdk.LogLevel
import com.onetwoid.sdk.LogSink
import com.onetwoid.sdk.OneTwoIdConfig
import com.onetwoid.sdk.OneTwoIdException
import org.hyperledger.ariesframework.connection.ConnectionService
import org.hyperledger.ariesframework.proofs.ProofCommand
import org.hyperledger.ariesframework.util.LoggerFactory
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/** The log floor and the https-only base URL (review M14). */
class LoggingAndConfigTest {
    private val seen = mutableListOf<Pair<LogLevel, String>>()

    @After
    fun reset() {
        SdkLog.sink = null
        SdkLog.minLevel = LogLevel.Info
    }

    private fun collect(min: LogLevel) {
        SdkLog.sink = LogSink { level, message, _ -> seen += level to message }
        SdkLog.minLevel = min
    }

    @Test
    fun `a debug line does not reach a sink configured at Info`() {
        collect(LogLevel.Info)
        SdkLog.debug("Proof request json: {...}")
        SdkLog.info("wallet ready")
        SdkLog.error("boom")
        assertEquals(listOf(LogLevel.Info to "wallet ready", LogLevel.Error to "boom"), seen)
    }

    @Test
    fun `the framework is silent below the floor, and speaks above it`() {
        collect(LogLevel.Info)
        val logger = LoggerFactory.getLogger(ProofCommand::class.java)
        assertFalse("framework debug must not be enabled at Info", logger.isDebugEnabled)
        assertTrue(logger.isInfoEnabled)
        logger.debug("Proof request json: {\"requested_attributes\":{...}}")
        assertTrue("no debug line may reach the sink", seen.isEmpty())
        logger.warn("Pickup messages failed")
        assertEquals(listOf(LogLevel.Warn to "[ProofCommand] Pickup messages failed"), seen)
    }

    @Test
    fun `opting in to Debug delivers framework debug lines`() {
        collect(LogLevel.Debug)
        val logger = LoggerFactory.getLogger(ConnectionService::class.java)
        assertTrue(logger.isDebugEnabled)
        logger.debug("Connection record: {...}")
        assertEquals(1, seen.size)
    }

    @Test
    fun `framework lines reach the sink with slf4j 2, which the AWS add-on brings`() {
        // Only slf4j 2 has this class; the unit tests run with it (testImplementation in build.gradle).
        Class.forName("org.slf4j.spi.SLF4JServiceProvider")
        collect(LogLevel.Info)
        LoggerFactory.getLogger(ProofCommand::class.java).warn("sent {} of {}", 1, 2)
        assertEquals(listOf(LogLevel.Warn to "[ProofCommand] sent 1 of 2"), seen)
    }

    @Test
    fun `without a sink nothing is enabled`() {
        SdkLog.minLevel = LogLevel.Debug
        assertFalse(SdkLog.enabled(LogLevel.Error))
    }

    @Test
    fun `the base URL must be https outside a debuggable build`() {
        checkApiBaseUrl("https://api.12id.com", debuggable = false)
        checkApiBaseUrl("http://10.0.2.2:3500", debuggable = true)
        for (url in listOf("http://api.12id.com", "ftp://api.12id.com", "api.12id.com", "")) {
            val error = runCatching { checkApiBaseUrl(url, debuggable = false) }.exceptionOrNull()
            assertTrue("expected a refusal for '$url', got $error", error is OneTwoIdException.InvalidConfiguration)
        }
        val release = runCatching { checkApiBaseUrl("http://api.12id.com", debuggable = false) }.exceptionOrNull()
        assertTrue(release!!.message!!.contains("debuggable"))
    }

    @Test
    fun `idle polling is off by default and at least 10 s when set`() {
        checkIdlePollInterval(null)
        checkIdlePollInterval(10.seconds)
        checkIdlePollInterval(60.seconds)
        for (interval in listOf(9.seconds, 1.seconds, Duration.ZERO)) {
            val error = runCatching { checkIdlePollInterval(interval) }.exceptionOrNull()
            assertTrue("expected a refusal for $interval, got $error", error is OneTwoIdException.InvalidConfiguration)
        }
    }

    @Test
    fun `the genesis keys must be minisign public keys, and at least one`() {
        val key = "RWQcw6JLDHFMuOVVvjNl887FZ2kqxSzBxotXAiQmvIYZCqb+10Dvu/s9"
        checkGenesisPublicKeys(listOf(key))
        checkGenesisPublicKeys(listOf(key, TestMinisign().publicKey))
        for (keys in listOf(emptyList(), listOf("not a key"), listOf(key, ""))) {
            val error = runCatching { checkGenesisPublicKeys(keys) }.exceptionOrNull()
            assertTrue("expected a refusal for $keys, got $error", error is OneTwoIdException.InvalidConfiguration)
        }
    }

    @Test
    fun `the genesis keys default to the built-in ones and are copied when set`() {
        assertEquals(PRODUCTION_GENESIS_PUBLIC_KEYS, OneTwoIdConfig("https://api.12id.com", { "t" }).genesisPublicKeys)
        val keys = mutableListOf("RWQcw6JLDHFMuOVVvjNl887FZ2kqxSzBxotXAiQmvIYZCqb+10Dvu/s9")
        val config = OneTwoIdConfig("https://api.12id.com", { "t" }, idlePollInterval = null, genesisPublicKeys = keys)
        keys.clear()
        assertEquals(1, config.genesisPublicKeys.size)
    }
}
