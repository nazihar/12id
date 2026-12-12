package com.onetwoid.reference

import android.Manifest
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.onetwoid.sdk.BiometricStatus
import com.onetwoid.sdk.Credential
import com.onetwoid.sdk.CredentialOffer
import com.onetwoid.sdk.ProofRequest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** The screens. Nothing here knows about 12id beyond the three SDK models it displays. */
class MainActivity : ComponentActivity() {
    private val viewModel: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val skin = Skins.chosen(this)
        when (skin?.style) {
            // Jubilee.kt sets the status-bar icons per screen (white on the navy sign-in screen).
            SkinStyle.MtbNeo, SkinStyle.Jubilee -> enableEdgeToEdge()
            // eJanata's status bar is dark blue (drawn in Janata.kt), so its icons are white.
            SkinStyle.Janata -> enableEdgeToEdge(statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
            else -> {}
        }
        setContent {
            when (skin?.style) {
                // First launch: the skin is chosen once and kept (Skins.chosen).
                null -> MaterialTheme { Surface(Modifier.fillMaxSize(), color = Chooser.page) { SkinChooser { Skins.choose(this, it); recreate() } } }
                SkinStyle.Standard -> MaterialTheme(colorScheme = lightColorScheme(primary = skin.primary, onPrimary = skin.onPrimary)) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) { App(viewModel, skin) }
                }
                SkinStyle.MtbNeo -> MtbNeoApp(viewModel, skin)
                SkinStyle.Janata -> JanataApp(viewModel, skin)
                SkinStyle.Jubilee -> JubileeApp(viewModel, skin)
            }
        }
    }
}

/** The skin chooser's colours: 12iD's own (the logo's blue), not any bank's. */
private object Chooser {
    val page = Color(0xFFF4F6FA)
    val blue = Color(0xFF004B87)
    val ink = Color(0xFF111827)
    val muted = Color(0xFF5B6475)
    val line = Color(0xFFE2E6EE)
}

/** Asked once, at the first launch. To choose again, clear the app's data or reinstall it. */
@Composable
private fun SkinChooser(onChoose: (Skin) -> Unit) {
    var picked by remember { mutableStateOf<Skin?>(null) }
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 24.dp),
    ) {
        Spacer(Modifier.height(24.dp))
        Image(painterResource(R.drawable.onetwoid_logo), contentDescription = "12iD", modifier = Modifier.height(52.dp))
        Spacer(Modifier.height(32.dp))
        Text("Choose the demo", color = Chooser.ink, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text(
            "Pick the bank this phone will show. The app keeps this choice: to choose again, clear the app's data or reinstall it.",
            color = Chooser.muted, fontSize = 15.sp, lineHeight = 22.sp,
        )
        Spacer(Modifier.height(28.dp))
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Skins.all.forEach { skin -> SkinRow(skin, onClick = { picked = skin }) }
        }
        Spacer(Modifier.height(32.dp))
        Text("12iD reference app · version ${BuildConfig.VERSION_NAME}", color = Chooser.muted, fontSize = 12.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
    }
    picked?.let { skin ->
        AlertDialog(
            onDismissRequest = { picked = null },
            containerColor = Color.White,
            icon = { SkinBadge(skin, Modifier.size(56.dp).clip(RoundedCornerShape(16.dp))) },
            title = { Text("Use ${skin.name}?", color = Chooser.ink, fontWeight = FontWeight.Bold) },
            text = { Text("From now on this app always opens as ${skin.name}.", color = Chooser.muted, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) },
            confirmButton = {
                Button(onClick = { onChoose(skin) }, colors = ButtonDefaults.buttonColors(containerColor = skin.primary, contentColor = skin.onPrimary)) { Text("Use ${skin.name}") }
            },
            dismissButton = { TextButton(onClick = { picked = null }) { Text("Back", color = Chooser.muted) } },
        )
    }
}

@Composable
private fun SkinRow(skin: Skin, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).background(Color.White).border(1.dp, Chooser.line, shape).clickable(onClick = onClick).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SkinBadge(skin, Modifier.size(56.dp).clip(RoundedCornerShape(16.dp)))
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(skin.name, color = Chooser.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(2.dp))
            Text(skin.organisation, color = Chooser.muted, fontSize = 13.5.sp)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Chooser.muted, modifier = Modifier.size(24.dp))
    }
}

/** Each bank's own mark; a skin without one shows its initial in its colour. */
@Composable
private fun SkinBadge(skin: Skin, modifier: Modifier) {
    when (skin.style) {
        SkinStyle.Jubilee -> JubileeBadge(modifier)
        SkinStyle.MtbNeo -> Box(modifier.background(Color.White).border(1.dp, Chooser.line, RoundedCornerShape(16.dp)), contentAlignment = Alignment.Center) {
            Image(painterResource(R.drawable.mtb_neo_logo), contentDescription = null, modifier = Modifier.size(44.dp))
        }
        // janata_logo.webp has a wide margin: drawn larger and cropped by the badge.
        SkinStyle.Janata -> Box(modifier.background(Color.White).border(1.dp, Chooser.line, RoundedCornerShape(16.dp)).clipToBounds(), contentAlignment = Alignment.Center) {
            Image(painterResource(R.drawable.janata_logo), contentDescription = null, modifier = Modifier.requiredSize(64.dp))
        }
        SkinStyle.Standard -> Box(modifier.background(skin.primary), contentAlignment = Alignment.Center) {
            Text(skin.name.take(1), color = skin.onPrimary, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun App(viewModel: MainViewModel, skin: Skin) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()

    Column(Modifier.fillMaxSize()) {
        Header(skin)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            ui.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            when (val screen = ui.screen) {
                Screen.SignIn -> SignIn(skin, ui.busy, viewModel::signIn)
                is Screen.Working -> Progress(screen.message)
                Screen.Photo -> PhotoStep(skin, ui.busy, viewModel::submitPhoto)
                Screen.Home -> Home(skin, ui, viewModel)
                Screen.ActionForm -> ActionForm(skin, ui.busy, viewModel::startAction, viewModel::backHome)
                is Screen.ActionWaiting -> {
                    Details(skin, screen.details)
                    Progress(screen.message)
                    TextButton(onClick = viewModel::backHome) { Text("Cancel") }
                }
                is Screen.ActionDone -> ActionDone(skin, screen, viewModel::backHome)
            }
        }
    }

    val activity = LocalContext.current as ComponentActivity
    ui.offer?.let { OfferDialog(skin, it, ui, onAccept = { viewModel.acceptOffer(activity) }, onDecline = viewModel::declineOffer) }
    val waiting = ui.screen as? Screen.ActionWaiting
    if (waiting != null) ui.request?.let { ApprovalDialog(skin, waiting.details, it, ui, onApprove = { viewModel.approveRequest(activity) }, onDecline = viewModel::declineRequest) }
    BackHandler(enabled = ui.screen is Screen.ActionForm || ui.screen is Screen.ActionDone, onBack = viewModel::backHome)
}

@Composable
private fun Header(skin: Skin) {
    Surface(color = skin.primary, contentColor = skin.onPrimary, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 20.dp, vertical = 16.dp)) {
            Text(skin.organisation, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Text(skin.tagline, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun SignIn(skin: Skin, busy: Boolean, onSignIn: (String, String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    Text("Sign in", style = MaterialTheme.typography.headlineSmall)
    OutlinedTextField(name, { name = it }, label = { Text("Your name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
    OutlinedTextField(code, { code = it }, label = { Text("Access code") }, singleLine = true, modifier = Modifier.fillMaxWidth())
    demoAccessCode?.let { Text("Demo access code: $it", style = MaterialTheme.typography.bodySmall) }
    Button(enabled = !busy && name.isNotBlank() && code.isNotBlank(), onClick = { onSignIn(name, code) }, modifier = Modifier.fillMaxWidth()) {
        Text("Sign in to ${skin.organisation}")
    }
}

/**
 * First sign-in at an organisation that uses face checks: it needs a photo of the user to compare a
 * live face with. A real organisation has it from its own onboarding; here the user takes it now.
 */
@Composable
private fun PhotoStep(skin: Skin, busy: Boolean, onPhoto: (ByteArray) -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    val takePhoto = rememberPhotoTaker(onPhoto) { problem = it }
    Text("Your photo", style = MaterialTheme.typography.headlineSmall)
    Text("${skin.organisation} keeps a photo of each customer. Before important steps it checks that the person holding this phone is you, by comparing your face with that photo.")
    Text("Take a clear photo of your face, looking at the camera.")
    problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    Button(enabled = !busy, onClick = { problem = null; takePhoto() }, modifier = Modifier.fillMaxWidth()) { Text("Take my photo") }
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

@Composable
private fun Progress(message: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        CircularProgressIndicator(Modifier.height(24.dp))
        Text(message)
    }
}

@Composable
private fun Home(skin: Skin, ui: Ui, viewModel: MainViewModel) {
    var confirmReset by remember { mutableStateOf(false) }
    ui.user?.let { Text("Hello, ${it.name}", style = MaterialTheme.typography.headlineSmall) }
    val card = ui.card
    if (card != null) {
        CardView(skin, card)
        Button(enabled = !ui.busy, onClick = viewModel::openActionForm, modifier = Modifier.fillMaxWidth()) { Text(skin.action.button) }
    } else if (ui.user?.cardAwaitsApproval == true) {
        Text("Your ${skin.cardTitle} card is waiting for ${skin.organisation} to approve it. This can take a while; check again later.")
        Button(enabled = !ui.busy, onClick = { viewModel.setUp() }, modifier = Modifier.fillMaxWidth()) { Text("Check again") }
    } else if (ui.user?.cardRejected == true) {
        Text("${skin.organisation} did not approve your ${skin.cardTitle} card. Please contact them.")
    } else {
        Text("You do not have your ${skin.cardTitle} card yet.")
        Button(enabled = !ui.busy, onClick = { viewModel.setUp() }, modifier = Modifier.fillMaxWidth()) { Text("Get my card") }
    }
    Spacer(Modifier.height(24.dp))
    TextButton(onClick = { confirmReset = true }) { Text("Reset this app") }

    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset this app?") },
            text = { Text("Your card is deleted from this phone and you are signed out. ${skin.organisation} gives you a new card when you sign in again.") },
            confirmButton = { Button(onClick = { confirmReset = false; viewModel.reset() }) { Text("Reset") } },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Keep") } },
        )
    }
}

@Composable
private fun CardView(skin: Skin, card: Credential) {
    Card(colors = CardDefaults.cardColors(containerColor = skin.primary, contentColor = skin.onPrimary), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(skin.organisation, style = MaterialTheme.typography.labelLarge)
            Text(skin.cardTitle, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Attributes(skin, card.attributes)
            card.expiresAtEpochSeconds?.let { Text(if (card.isExpired()) "Expired" else "Valid until ${formatDate(it)}", style = MaterialTheme.typography.labelMedium) }
        }
    }
}

/** The attributes the skin names, with its labels, in its order. */
@Composable
private fun Attributes(skin: Skin, attributes: Map<String, String>) {
    skin.attributeLabels.forEach { (name, label) ->
        attributes[name]?.let { Text("$label: $it") }
    }
}

@Composable
private fun ActionForm(skin: Skin, busy: Boolean, onStart: (Map<String, String>) -> Unit, onBack: () -> Unit) {
    val values = remember { mutableStateMapOf<String, String>() }
    Text(skin.action.title, style = MaterialTheme.typography.headlineSmall)
    skin.action.fields.forEach { field ->
        OutlinedTextField(
            value = values[field.key].orEmpty(),
            onValueChange = { values[field.key] = it },
            label = { Text(field.label) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = if (field.numeric) KeyboardType.Number else KeyboardType.Text),
            modifier = Modifier.fillMaxWidth(),
        )
    }
    Button(enabled = !busy && skin.action.fields.all { !values[it.key].isNullOrBlank() }, onClick = { onStart(values.toMap()) }, modifier = Modifier.fillMaxWidth()) {
        Text("Continue")
    }
    TextButton(onClick = onBack) { Text("Back") }
}

@Composable
private fun Details(skin: Skin, details: Map<String, String>) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        skin.action.fields.forEach { field -> details[field.key]?.let { Text("${field.label}: $it", style = MaterialTheme.typography.titleMedium) } }
    }
}

@Composable
private fun ActionDone(skin: Skin, screen: Screen.ActionDone, onBack: () -> Unit) {
    Text(if (screen.approved) skin.action.approved else skin.action.declined, style = MaterialTheme.typography.headlineSmall)
    Details(skin, screen.details)
    if (screen.approved && screen.shared.isNotEmpty()) {
        Text("${skin.organisation} received:", style = MaterialTheme.typography.labelLarge)
        screen.shared.forEach { (name, value) -> Text("${skin.attributeLabels[name] ?: name}: $value") }
    }
    Button(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Done") }
}

@Composable
private fun OfferDialog(skin: Skin, offer: CredentialOffer, ui: Ui, onAccept: () -> Unit, onDecline: () -> Unit) {
    val faceCheck = offer.biometric?.status == BiometricStatus.Pending
    AlertDialog(
        onDismissRequest = {},
        title = { Text("Your ${skin.cardTitle} card") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("${skin.organisation} wants to add this card to your phone:")
                Attributes(skin, offer.attributes)
                if (faceCheck) FaceCheckNote(skin, offer.biometric?.attemptsRemaining)
                ui.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = { Button(enabled = !ui.busy, onClick = onAccept) { Text(if (faceCheck) "Check my face" else "Add card") } },
        dismissButton = { OutlinedButton(enabled = !ui.busy, onClick = onDecline) { Text("Not now") } },
    )
}

@Composable
private fun FaceCheckNote(skin: Skin, attemptsRemaining: Int?) {
    Text(
        "${skin.organisation} first checks that it is you: you look at the camera for a few seconds." + (attemptsRemaining?.let { " Attempts left: $it." } ?: ""),
        style = MaterialTheme.typography.bodySmall,
    )
}

/** What the user approves: the action's details, what is shared, and what is proven without being shown. */
@Composable
private fun ApprovalDialog(skin: Skin, details: Map<String, String>, request: ProofRequest, ui: Ui, onApprove: () -> Unit, onDecline: () -> Unit) {
    val faceCheck = request.biometric?.status == BiometricStatus.Pending
    val shared = request.shared(skin)
    val proven = request.proven(skin)
    AlertDialog(
        onDismissRequest = {},
        title = { Text(skin.action.confirm) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Details(skin, details)
                if (shared.isNotEmpty()) Text("${skin.organisation} will see: ${shared.joinToString()}.")
                if (proven.isNotEmpty()) Text("Proven without being shown: ${proven.joinToString()}.")
                if (faceCheck) FaceCheckNote(skin, request.biometric?.attemptsRemaining)
                ui.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = { Button(enabled = !ui.busy, onClick = onApprove) { Text(if (faceCheck) "Check my face and approve" else "Approve") } },
        dismissButton = { OutlinedButton(enabled = !ui.busy, onClick = onDecline) { Text("Decline") } },
    )
}

/** The attributes the organisation will see, with the skin's labels. */
internal fun ProofRequest.shared(skin: Skin): List<String> = attributeGroups.flatMap { it.attributeNames }.map { skin.attributeLabels[it] ?: it }

/** What is proven without being shown. */
internal fun ProofRequest.proven(skin: Skin): List<String> = predicates.map { predicate ->
    if (predicate.attributeName == "expiresOn") "your card is still valid"
    else "${skin.attributeLabels[predicate.attributeName] ?: predicate.attributeName} ${predicate.operator} ${predicate.value}"
}

internal fun formatDate(epochSeconds: Long): String =
    SimpleDateFormat("d MMM yyyy", Locale.getDefault()).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(epochSeconds * 1000))
