package org.hyperledger.ariesframework.proofs

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.hyperledger.ariesframework.ledger.LedgerUnreachableException
import org.hyperledger.ariesframework.util.Base58
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

// 12id fork change (F12): a tails file is fetched with the framework's client, size-limited and checked against its hash.
class TailsFileTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private val client = OkHttpClient()
    private val content = ByteArray(300_000) { (it % 251).toByte() }
    private val hash = Base58.encode(MessageDigest.getInstance("SHA-256").digest(content))

    @Before
    fun start() {
        server = MockWebServer().apply { start() }
    }

    @After
    fun stop() {
        server.shutdown()
    }

    private fun served(bytes: ByteArray) = MockResponse().setBody(Buffer().write(bytes))

    private fun url() = server.url("/tails/$hash").toString()

    @Test
    fun aMatchingFileIsKeptUnderItsHash() {
        server.enqueue(served(content))
        val target = folder.root.resolve("tails/$hash")

        val file = TailsFile.fetch(client, url(), hash, target)

        assertEquals(target, file)
        assertArrayEquals(content, file.readBytes())
        assertEquals("no partial file is left", listOf(hash), folder.root.resolve("tails").list()!!.toList())
    }

    // F16: two cards of one registry, or the preparation and the answer, can need the same new file at once.
    @Test
    fun downloadsOfTheSameFileAtOnceDoNotDisturbEachOther() {
        repeat(4) { server.enqueue(served(content).throttleBody(100_000, 100, TimeUnit.MILLISECONDS)) }
        val target = folder.root.resolve("tails/$hash")
        val pool = Executors.newFixedThreadPool(4)

        val files = pool.invokeAll(List(4) { Callable { TailsFile.fetch(client, url(), hash, target) } }).map { it.get() }

        pool.shutdown()
        assertEquals(List(4) { target }, files)
        assertArrayEquals(content, target.readBytes())
        assertEquals(listOf(hash), target.parentFile!!.list()!!.toList())
    }

    // F14: no network is not a bad file.
    @Test
    fun aHostThatDoesNotAnswerIsUnreachable() {
        val url = url()
        server.shutdown()
        val target = folder.root.resolve("tails/$hash")

        try {
            TailsFile.fetch(client, url, hash, target)
            fail("expected LedgerUnreachableException")
        } catch (error: LedgerUnreachableException) {
            assertTrue(error.cause is IOException)
        }
        assertFalse(target.exists())
    }

    @Test
    fun aCorruptedDownloadIsRefusedAndNotCached() {
        val corrupted = content.copyOf().also { it[150_000] = (it[150_000] + 1).toByte() }
        server.enqueue(served(corrupted))
        val target = folder.root.resolve("tails/$hash")

        try {
            TailsFile.fetch(client, url(), hash, target)
            fail("a corrupted tails file must be refused")
        } catch (error: TailsFile.TailsFileException) {
            assertTrue(error.message!!.contains("does not match its hash"))
        }
        assertFalse(target.exists())
        assertEquals("no partial file is left", 0, folder.root.resolve("tails").list()!!.size)
    }

    @Test
    fun aFileOverTheLimitIsRefused() {
        server.enqueue(served(content))

        try {
            TailsFile.fetch(client, url(), hash, folder.root.resolve("tails/$hash"), maxBytes = 100_000)
            fail("an oversized tails file must be refused")
        } catch (error: TailsFile.TailsFileException) {
            assertTrue(error.message!!.contains("100000"))
        }
    }

    @Test
    fun aCachedFileIsUsedWhenItMatchesAndFetchedAgainWhenItDoesNot() {
        val target = folder.root.resolve("tails/$hash").apply { parentFile!!.mkdirs() }
        target.writeBytes(content)
        TailsFile.fetch(client, url(), hash, target)
        assertEquals("a good cached file is not downloaded again", 0, server.requestCount)

        target.writeBytes(content.copyOf(1_000))
        server.enqueue(served(content))
        TailsFile.fetch(client, url(), hash, target)
        assertEquals(1, server.requestCount)
        assertArrayEquals(content, target.readBytes())
    }

    @Test
    fun aRefusedDownloadIsAnError() {
        server.enqueue(MockResponse().setResponseCode(404))

        try {
            TailsFile.fetch(client, url(), hash, folder.root.resolve("tails/$hash"))
            fail("a 404 must be an error")
        } catch (error: TailsFile.TailsFileException) {
            assertTrue(error.message!!.contains("HTTP 404"))
        }
    }
}
