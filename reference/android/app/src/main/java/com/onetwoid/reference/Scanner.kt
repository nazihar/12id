package com.onetwoid.reference

import android.Manifest
import android.content.Context
import android.util.Log
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import java.util.concurrent.Executors

/**
 * The back camera, reading QR codes. [onText] gets each code's text and answers true to stop. Pictures are read
 * on the phone and not kept. It has nothing to do with the 12id SDK: the code names a request at the app's own
 * backend, which then asks 12id for the proof.
 */
@Composable
internal fun QrScanner(onText: (String) -> Boolean, onProblem: (String) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val currentOnText by rememberUpdatedState(onText)
    var granted by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        granted = it
        if (!it) onProblem("The camera is needed to scan. Allow it in the phone's settings, or use your customer ID.")
    }
    LaunchedEffect(Unit) { permission.launch(Manifest.permission.CAMERA) }
    if (!granted) return

    val view = remember { PreviewView(context) }
    AndroidView({ view }, Modifier.fillMaxSize())
    LaunchedEffect(view) {
        try {
            scan(context, owner, view) { currentOnText(it) }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            Log.w("reference-app", "scanner", e)
            onProblem("The camera did not start. Use your customer ID instead.")
        }
    }
}

/** Runs the camera until [onText] accepts a code or the screen is left. */
private suspend fun scan(context: Context, owner: LifecycleOwner, view: PreviewView, onText: (String) -> Boolean) {
    val provider = ProcessCameraProvider.awaitInstance(context)
    val texts = Channel<String>(Channel.CONFLATED)
    val executor = Executors.newSingleThreadExecutor()
    val preview = Preview.Builder().build().apply { surfaceProvider = view.surfaceProvider }
    // The default of 640 × 480 is coarse for a code on a laptop at arm's length.
    val size = ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()
    val analysis = ImageAnalysis.Builder().setResolutionSelector(size).build()
    analysis.setAnalyzer(executor) { image -> image.use { read(it)?.let(texts::trySend) } }
    try {
        provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
        for (text in texts) if (onText(text)) return
    } finally {
        provider.unbind(preview, analysis)
        executor.shutdown()
    }
}

/** The text of the QR code in the picture, or null. The brightness is enough, and a QR code may be turned any way. */
private fun read(image: ImageProxy): String? {
    val plane = image.planes[0]
    val pixels = ByteArray(plane.rowStride * image.height)
    plane.buffer.run { get(pixels, 0, minOf(remaining(), pixels.size)) }
    return readQr(pixels, plane.rowStride, image.width, image.height)
}

internal fun readQr(brightness: ByteArray, rowStride: Int, width: Int, height: Int): String? = try {
    val source = PlanarYUVLuminanceSource(brightness, rowStride, height, 0, 0, width, height, false)
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), mapOf(DecodeHintType.TRY_HARDER to true)).text
} catch (_: ReaderException) {
    null
}
