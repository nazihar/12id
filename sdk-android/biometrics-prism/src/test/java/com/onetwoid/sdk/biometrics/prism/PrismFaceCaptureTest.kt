package com.onetwoid.sdk.biometrics.prism

import com.bankvision.sdk.BankVisionResult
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
        assertTrue(PrismOutcome.of(BankVisionResult.Cancelled) is OneTwoIdException.BiometricCancelled)
        val error = PrismOutcome.of(BankVisionResult.Error("camera permission denied", null, null))
        assertTrue(error is OneTwoIdException.Internal)
        assertTrue(error!!.message!!.contains("camera permission denied"))
    }

    @Test
    fun `a document step cannot happen in reference_match`() {
        assertTrue(PrismOutcome.of(BankVisionResult.NeedsIdUpload("s", "t", null)) is OneTwoIdException.Internal)
    }
}
