package com.onetwoid.sdk.biometrics.prism

import com.prismid.sdk.PrismIdResult
import com.onetwoid.sdk.OneTwoIdException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PrismFaceCaptureTest {
    @Test
    fun `reads the platform's session configuration`() {
        val request = PrismRequest.parse("""{"baseUrl":"https://prism.bank.example","sessionToken":"st_abc","locale":"bn"}""")
        assertEquals("https://prism.bank.example", request.baseUrl)
        assertEquals("st_abc", request.sessionToken)
        assertEquals("bn", request.locale)
        assertNull(PrismRequest.parse("""{"baseUrl":"https://p","sessionToken":"t"}""").locale)
    }

    @Test
    fun `never prints the session token`() {
        val request = PrismRequest.parse("""{"baseUrl":"https://p","sessionToken":"st_secret","locale":"en"}""")
        assertFalse(request.toString().contains("st_secret"))
    }

    @Test
    fun `refuses a configuration that is not prism's`() {
        val bad = listOf(
            """{"sessionId":"s","region":"ap-south-1"}""",
            """{"baseUrl":"prism.example","sessionToken":"t"}""",
            """{"baseUrl":"https://p","sessionToken":"  "}""",
            "not json",
        )
        for (json in bad) assertThrows(json, OneTwoIdException.Internal::class.java) { PrismRequest.parse(json) }
    }

    @Test
    fun `a cancel is a cancel and an error is internal`() {
        assertTrue(PrismOutcome.of(PrismIdResult.Cancelled) is OneTwoIdException.BiometricCancelled)
        val error = PrismOutcome.of(PrismIdResult.Error("camera permission denied", null, null))
        assertTrue(error is OneTwoIdException.Internal)
        assertTrue(error!!.message!!.contains("camera permission denied"))
    }

    @Test
    fun `the theme reaches Prism field by field, and an unset one keeps Prism's`() {
        val prism = PrismFaceTheme(primary = 0xFF0A8A78.toInt(), onPrimary = -1, text = 0xFF111111.toInt(), cornerRadiusDp = 8f, font = 42).toPrism()
        assertEquals(0xFF0A8A78.toInt(), prism.primary)
        assertEquals(-1, prism.onPrimary)
        assertEquals(0xFF111111.toInt(), prism.textPrimary)
        assertEquals(8f, prism.cornerRadiusDp)
        assertEquals(42, prism.fontRes)
        assertNull(prism.background)
        assertNull(prism.error)
        assertEquals(com.prismid.sdk.PrismIdTheme(), PrismFaceTheme().toPrism())
    }

    @Test
    fun `the theme can change between scans`() {
        val capture = PrismFaceCapture()
        assertNull(capture.theme)
        capture.theme = PrismFaceTheme(primary = 1)
        assertEquals(1, capture.theme!!.primary)
    }

    @Test
    fun `a document step cannot happen in reference_match`() {
        assertTrue(PrismOutcome.of(PrismIdResult.NeedsIdUpload("s", "t", null)) is OneTwoIdException.Internal)
    }
}
