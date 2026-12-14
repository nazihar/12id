package com.onetwoid.reference

import android.Manifest
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** The one screen host. The screens are in Jubilee.kt; nothing there knows about 12id beyond the SDK models it displays. */
class MainActivity : ComponentActivity() {
    private val viewModel: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Jubilee.kt sets the status-bar icons per screen (white on the navy sign-in screen).
        enableEdgeToEdge()
        setContent { JubileeApp(viewModel, Skins.jubilee) }
    }
}

/** Opens the camera app for the photo on file; [onProblem] when no photo came back. */
@Composable
internal fun rememberPhotoTaker(onPhoto: (ByteArray) -> Unit, onProblem: (String) -> Unit): () -> Unit {
    val context = LocalContext.current
    val camera = rememberLauncherForActivityResult(Photo.Capture()) { taken ->
        val photo = if (taken) Photo.taken(context) else null
        if (photo != null) onPhoto(photo) else onProblem("No photo was taken.")
    }
    // The face-check add-on declares the camera permission, so Android wants it granted before any camera use.
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) camera.launch(Photo.target(context)) else onProblem("The camera is needed to take your photo.")
    }
    return { permission.launch(Manifest.permission.CAMERA) }
}

internal fun formatDate(epochSeconds: Long): String =
    SimpleDateFormat("d MMM yyyy", Locale.getDefault()).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(epochSeconds * 1000))
