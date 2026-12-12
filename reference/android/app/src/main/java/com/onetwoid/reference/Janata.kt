package com.onetwoid.reference

import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.onetwoid.sdk.BiometricStatus
import com.onetwoid.sdk.Credential
import com.onetwoid.sdk.CredentialOffer
import com.onetwoid.sdk.ProofRequest
import kotlinx.coroutines.launch
import java.util.Calendar

/*
 * The Janata Bank skin: a copy of the login and home screens of Janata Bank's own app, eJanata, with
 * this app's two flows in it (the card is issued at the first login; Janata Bank Transfer is approved
 * with the card). Only the look is here. The flows are MainViewModel's, the SDK calls Wallet.kt's,
 * exactly as for the other skins. Colours and sizes were measured from screenshots of eJanata
 * (janata/login.webp, janata/home.webp); its font is Roboto, bundled (Apache-Roboto.txt). Controls that are not part
 * of the demo show a short note.
 */

private object Ej {
    val blue = Color(0xFF0099CC)
    val statusBar = Color(0xFF007398)
    val band = Color(0xFF00B7F2)
    val bar = Color(0xFFCCCCCC)
    val page = Color(0xFFFAFAFA)
    val rule = Color(0xFFDDDDDD)
    val underline = Color(0xFF9E9E9E)
    val wordmark = Color(0xFF1A8CB4)
    val ink = Color(0xFF1C1C1C)
    val hint = Color(0xFF5F5F5F)
    val muted = Color(0xFF757575)
    val link = Color(0xFF2E8FDB)
    val forgot = Color(0xFFE8453C)
    val footnote = Color(0xFFB3B5B7)
    val toggleBorder = Color(0xFF1D333A)
    val toggleText = Color(0xFF182D2A)
    val inactive = Color(0xFF9A9A9A)
    val taka = Color(0xFFFFFF00)
    val shadow = Color(0xFF3F7F9F)
    val tint = Color(0xFFE5F5FB)
    val error = Color(0xFFC0392B)
    val errorBackground = Color(0xFFFDECEA)
}

/** eJanata's font, bundled: some phones (MIUI) replace the system font with one that ignores Medium and Bold. */
private val Roboto = FontFamily(
    Font(R.font.roboto_regular, FontWeight.Normal),
    Font(R.font.roboto_medium, FontWeight.Medium),
    Font(R.font.roboto_bold, FontWeight.Bold),
)

/** Roboto everywhere, with no letter spacing (Material's body text has 0.5sp; eJanata's has none). */
private fun roboto(): Typography = Typography().run {
    fun TextStyle.r() = copy(fontFamily = Roboto)
    Typography(
        displayLarge = displayLarge.r(), displayMedium = displayMedium.r(), displaySmall = displaySmall.r(),
        headlineLarge = headlineLarge.r(), headlineMedium = headlineMedium.r(), headlineSmall = headlineSmall.r(),
        titleLarge = titleLarge.r(), titleMedium = titleMedium.r(), titleSmall = titleSmall.r(),
        bodyLarge = bodyLarge.r().copy(letterSpacing = 0.sp), bodyMedium = bodyMedium.r().copy(letterSpacing = 0.sp), bodySmall = bodySmall.r(),
        labelLarge = labelLarge.r(), labelMedium = labelMedium.r(), labelSmall = labelSmall.r(),
    )
}

@Composable
fun JanataApp(viewModel: MainViewModel, skin: Skin) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val notInDemo: () -> Unit = {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            snackbar.showSnackbar("Not part of this demo")
        }
    }

    // Which of the transfers the form is for; the waiting, approval and result screens read it from the details.
    var transferTitle by rememberSaveable { mutableStateOf(jbTransfers.first().title) }
    val transfer = jbTransfers.first { it.title == transferTitle }
    val startTransfer: (TransferKind) -> Unit = { kind ->
        transferTitle = kind.title
        if (ui.card != null) viewModel.openActionForm() else viewModel.setUp()
    }

    MaterialTheme(colorScheme = lightColorScheme(primary = Ej.blue, onPrimary = Color.White, background = Color.White, surface = Color.White), typography = roboto()) {
        Column(Modifier.fillMaxSize().background(Color.White)) {
            // The app draws under the status bar (MainActivity); eJanata's is a darker blue than its bar.
            Spacer(Modifier.fillMaxWidth().background(Ej.statusBar).statusBarsPadding())
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (val screen = ui.screen) {
                    Screen.SignIn -> Login(ui, viewModel::signIn, notInDemo)
                    is Screen.Working -> Working(screen.message)
                    Screen.Photo -> PhotoOnFile(skin, ui, viewModel::submitPhoto)
                    Screen.Home -> Home(skin, ui, viewModel, startTransfer, notInDemo)
                    Screen.ActionForm -> TransferForm(transfer, ui, viewModel::startAction, viewModel::backHome)
                    is Screen.ActionWaiting -> TransferWaiting(skin, ui, screen, viewModel::backHome)
                    is Screen.ActionDone -> TransferDone(skin, ui, screen, viewModel::backHome)
                }
                SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 80.dp))
            }
        }

        val activity = LocalContext.current as ComponentActivity
        ui.offer?.let { OfferSheet(skin, it, ui, onAccept = { viewModel.acceptOffer(activity) }, onDecline = viewModel::declineOffer) }
        val waiting = ui.screen as? Screen.ActionWaiting
        if (waiting != null) ui.request?.let { ApprovalSheet(skin, waiting.details, it, ui, onApprove = { viewModel.approveRequest(activity) }, onDecline = viewModel::declineRequest) }
        BackHandler(enabled = ui.screen is Screen.ActionForm || ui.screen is Screen.ActionDone, onBack = viewModel::backHome)
    }
}

// ---- Login (eJanata's own login screen) ----

@Composable
private fun Login(ui: Ui, onSignIn: (String, String) -> Unit, notInDemo: () -> Unit) {
    var userId by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    val ready = !ui.busy && userId.isNotBlank() && password.isNotBlank()

    Column(Modifier.fillMaxSize()) {
        AppBar {
            Text("Login", color = Color.White, fontSize = 25.sp, modifier = Modifier.padding(start = 18.dp).weight(1f))
            LanguageToggle(notInDemo)
            Spacer(Modifier.width(31.dp))
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            Stripe(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().fillMaxWidth().height(32.dp))
            Column(Modifier.fillMaxSize().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
                Spacer(Modifier.height(5.dp))
                Logo()
                Text("Digital Banking For Janata", color = Ej.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.4).sp)
                Spacer(Modifier.height(19.dp))
                WhiteCard(Modifier.padding(horizontal = 21.dp)) {
                    Spacer(Modifier.height(26.dp))
                    LineField(userId, { userId = it }, "Enter User ID")
                    Spacer(Modifier.height(13.dp))
                    LineField(password, { password = it }, "Enter Password", hidden = true)
                    demoAccessCode?.let { Text("Demo: any User ID, password $it", color = Ej.muted, fontSize = 14.sp, modifier = Modifier.padding(top = 8.dp)) }
                    ui.error?.let { Text(it, color = Ej.error, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp)) }
                    Spacer(Modifier.height(16.dp))
                    // eJanata's Login button is solid blue even with empty fields; it does nothing until both are filled.
                    BlueButton("Login", enabled = !ui.busy, onClick = { if (ready) onSignIn(userId, password) }, modifier = Modifier.align(Alignment.CenterHorizontally), busy = ui.busy, fontSize = 22.sp)
                    Spacer(Modifier.height(20.dp))
                    Row(Modifier.align(Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
                        Text("New in eJanata?", color = Ej.ink, fontSize = 18.sp)
                        Text("Signup", color = Ej.link, fontSize = 18.sp, fontWeight = FontWeight.Medium, modifier = Modifier.clickable(onClick = notInDemo).padding(horizontal = 14.dp))
                        Text("Now", color = Ej.ink, fontSize = 18.sp)
                    }
                    Spacer(Modifier.height(29.dp))
                    Text("Forgot Password?", color = Ej.forgot, fontSize = 18.sp, fontWeight = FontWeight.Medium, modifier = Modifier.align(Alignment.CenterHorizontally).clickable(onClick = notInDemo))
                    Spacer(Modifier.height(22.dp))
                }
                Spacer(Modifier.height(105.dp))
                Row(Modifier.fillMaxWidth()) {
                    listOf("FAQ", "Branch", "ATM", "Info", "Privacy", "Contact").forEach {
                        Text(it, color = Ej.ink, fontSize = 15.sp, textAlign = TextAlign.Center, maxLines = 1, softWrap = false, modifier = Modifier.weight(1f).clickable(onClick = notInDemo))
                    }
                }
                Spacer(Modifier.height(19.dp))
                Text(
                    "All rights reserved. Copyright @2023. Janata Bank Limited.\nVersion 1.0.1.1",
                    color = Ej.footnote, fontSize = 13.sp, lineHeight = 13.sp, textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
                Spacer(Modifier.height(64.dp))
            }
        }
    }
}

/** The blue bar at the top of every eJanata screen, with a shadow onto what is under it. */
@Composable
private fun AppBar(content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.zIndex(1f).fillMaxWidth().height(61.dp).shadow(4.dp).background(Ej.blue),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** BN | EN. The app is in English only; BN shows the note. */
@Composable
private fun LanguageToggle(notInDemo: () -> Unit) {
    val shape = RoundedCornerShape(6.dp)
    Row(Modifier.width(111.dp).height(28.dp).clip(shape).border(2.dp, Ej.toggleBorder, shape)) {
        Box(Modifier.weight(1f).fillMaxHeight().clickable(onClick = notInDemo), contentAlignment = Alignment.Center) {
            Text("BN", color = Ej.toggleText, fontSize = 16.sp, fontWeight = FontWeight.Medium)
        }
        Box(Modifier.width(2.dp).fillMaxHeight().background(Ej.toggleBorder))
        Box(Modifier.weight(1f).fillMaxHeight().background(Color.White), contentAlignment = Alignment.Center) {
            Text("EN", color = Ej.toggleText, fontSize = 16.sp, fontWeight = FontWeight.Medium)
        }
    }
}

/** Janata Bank's symbol (janata_logo.webp, which has a wide margin, so it is cropped here) and the "eJanata" wordmark. */
@Composable
private fun Logo(modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(48.dp, 37.dp).clipToBounds(), contentAlignment = Alignment.Center) {
            Image(painterResource(R.drawable.janata_logo), contentDescription = "Janata Bank", modifier = Modifier.requiredSize(57.dp))
        }
        Spacer(Modifier.width(6.dp))
        Text("eJanata", color = Ej.wordmark, fontSize = 32.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp)
    }
}

/** eJanata's white card with round corners and a soft blue shadow. */
@Composable
private fun WhiteCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(22.dp)
    Column(
        modifier.fillMaxWidth().shadow(8.dp, shape, ambientColor = Ej.shadow, spotColor = Ej.shadow).clip(shape).background(Color.White).padding(horizontal = 22.dp),
        content = content,
    )
}

/** A field with only a line under it; the hint is the label. */
@Composable
private fun LineField(value: String, onValue: (String) -> Unit, hint: String, hidden: Boolean = false, numeric: Boolean = false) {
    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().height(44.dp), contentAlignment = Alignment.CenterStart) {
            BasicTextField(
                value = value,
                onValueChange = onValue,
                singleLine = true,
                textStyle = TextStyle(fontFamily = Roboto, fontSize = 18.sp, color = Color.Black),
                cursorBrush = SolidColor(Ej.blue),
                visualTransformation = if (hidden) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(keyboardType = if (hidden) KeyboardType.Password else if (numeric) KeyboardType.Number else KeyboardType.Text),
                modifier = Modifier.fillMaxWidth(),
                decorationBox = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(hint, fontSize = 18.sp, color = Ej.hint)
                        inner()
                    }
                },
            )
        }
        Spacer(Modifier.height(5.dp))
        HorizontalDivider(thickness = 1.dp, color = Ej.underline)
    }
}

/** eJanata's button: blue, small round corners, a little shadow; faded while it cannot be pressed. */
@Composable
private fun BlueButton(text: String, enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, busy: Boolean = false, fontSize: TextUnit = 18.sp) {
    val shape = RoundedCornerShape(9.dp)
    Box(
        modifier.widthIn(min = 75.dp).height(43.dp).alpha(if (enabled || busy) 1f else 0.55f)
            .shadow(4.dp, shape).clip(shape).background(Ej.blue)
            .clickable(enabled = enabled, onClick = onClick).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.dp)
        else Text(text, color = Color.White, fontSize = fontSize)
    }
}

@Composable
private fun TextAction(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().height(44.dp).clip(RoundedCornerShape(8.dp)).clickable(enabled = enabled, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(text, color = if (enabled) Ej.blue else Ej.muted, fontSize = 16.sp, fontWeight = FontWeight.Medium)
    }
}

/**
 * The blue ribbons across the bottom of eJanata's login screen: a light blue band, a dark one that
 * thins to the right, a pale wedge on the left, and a deep band under a thin white line.
 */
@Composable
private fun Stripe(modifier: Modifier) {
    Canvas(modifier) {
        band(listOf(0.38f, 0.35f, 0.36f), listOf(0.96f, 0.80f, 0.96f), Brush.horizontalGradient(listOf(Color(0xFF0199D1), Color(0xFF004F9D), Color(0xFF017FC1))))
        band(listOf(0.38f, 0.35f, 0.36f), listOf(0.48f, 0.53f, 0.37f), SolidColor(Color(0xFF0160AE)))
        band(listOf(0.48f, 0.53f, 0.37f), listOf(0.72f, 0.55f, 0.37f), SolidColor(Color(0xFF01B2E0)), middle = 0.45f)
        band(listOf(0.10f, 0.19f, 0.04f), listOf(0.38f, 0.35f, 0.36f), SolidColor(Color(0xFF00A1D6)))
        val line = Path().apply { moveTo(0f, 0.72f * size.height); lineTo(0.5f * size.width, 0.55f * size.height); lineTo(size.width, 0.37f * size.height) }
        drawPath(line, Color.White, style = Stroke(1.5.dp.toPx()))
    }
}

/** A band from the left edge to the right one; [top] and [bottom] are its edges at the left, at [middle] and at the right, as parts of the height. */
private fun DrawScope.band(top: List<Float>, bottom: List<Float>, brush: Brush, middle: Float = 0.5f) {
    val xs = listOf(0f, middle * size.width, size.width)
    val path = Path().apply {
        moveTo(xs[0], top[0] * size.height)
        for (i in 1..2) lineTo(xs[i], top[i] * size.height)
        for (i in 2 downTo 0) lineTo(xs[i], bottom[i] * size.height)
        close()
    }
    drawPath(path, brush)
}

// ---- First login: progress, the photo on file, the card offer ----

@Composable
private fun Working(message: String) {
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Logo()
        Spacer(Modifier.height(48.dp))
        CircularProgressIndicator(color = Ej.blue, strokeWidth = 3.dp)
        Spacer(Modifier.height(20.dp))
        Text(message, color = Ej.ink, fontSize = 15.sp, textAlign = TextAlign.Center)
    }
}

@Composable
private fun PhotoOnFile(skin: Skin, ui: Ui, onPhoto: (ByteArray) -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    val takePhoto = rememberPhotoTaker(onPhoto) { problem = it }
    InnerScreen("Your photo", null) {
        WhiteCard {
            Spacer(Modifier.height(20.dp))
            Text("${skin.organisation} keeps a photo of each customer. Before important steps it checks that the person holding this phone is you, by comparing your face with that photo.", color = Ej.ink, fontSize = 15.sp)
            Spacer(Modifier.height(12.dp))
            Text("Take a clear photo of your face:", color = Ej.ink, fontSize = 15.sp)
            photoTips.forEach { tip ->
                Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Check, null, tint = Ej.blue, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(tip, color = Ej.ink, fontSize = 15.sp)
                }
            }
            (problem ?: ui.error)?.let { Text(it, color = Ej.error, fontSize = 14.sp, modifier = Modifier.padding(top = 12.dp)) }
            Spacer(Modifier.height(24.dp))
            BlueButton("Take my photo", enabled = !ui.busy, onClick = { problem = null; takePhoto() }, modifier = Modifier.align(Alignment.CenterHorizontally), busy = ui.busy)
            Spacer(Modifier.height(22.dp))
        }
    }
}

@Composable
private fun OfferSheet(skin: Skin, offer: CredentialOffer, ui: Ui, onAccept: () -> Unit, onDecline: () -> Unit) {
    val faceCheck = offer.biometric?.status == BiometricStatus.Pending
    JanataDialog {
        Icon(Icons.Outlined.VerifiedUser, null, tint = Ej.blue, modifier = Modifier.size(40.dp))
        Text("Verify this phone", color = Ej.blue, fontSize = 20.sp, fontWeight = FontWeight.Medium)
        Text("${skin.organisation} adds your ${skin.cardTitle} card to this phone. With it you approve transfers on this phone, with no OTP.", color = Ej.ink, fontSize = 15.sp)
        Facts(skin.attributeLabels.mapNotNull { (name, label) -> offer.attributes[name]?.let { label to it } })
        if (faceCheck) FaceNote(skin, offer.biometric?.attemptsRemaining)
        ui.error?.let { Text(it, color = Ej.error, fontSize = 14.sp) }
        BlueButton(if (faceCheck) "Check my face" else "Add card", enabled = !ui.busy, onClick = onAccept, modifier = Modifier.fillMaxWidth(), busy = ui.busy)
        TextAction("Not now", enabled = !ui.busy, onClick = onDecline)
    }
}

@Composable
private fun FaceNote(skin: Skin, attemptsRemaining: Int?) {
    Text(
        "${skin.organisation} first checks that it is you: you look at the camera for a few seconds." + (attemptsRemaining?.let { " Attempts left: $it." } ?: ""),
        color = Ej.muted, fontSize = 13.sp,
    )
}

@Composable
private fun JanataDialog(content: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = {}, properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false)) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(Color.White).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}

/** Label/value rows, as on a receipt. */
@Composable
private fun Facts(rows: List<Pair<String, String>>) {
    if (rows.isEmpty()) return
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ej.page).border(1.dp, Ej.rule, RoundedCornerShape(10.dp)).padding(horizontal = 16.dp, vertical = 6.dp)) {
        rows.forEachIndexed { i, (label, value) ->
            if (i > 0) HorizontalDivider(color = Ej.rule)
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = Ej.muted, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Text(value, color = Ej.ink, fontSize = 15.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.End)
            }
        }
    }
}

// ---- Home (eJanata's own home screen): Accounts, Transfers, More ----

@Composable
private fun Home(skin: Skin, ui: Ui, viewModel: MainViewModel, onTransfer: (TransferKind) -> Unit, notInDemo: () -> Unit) {
    var tab by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize().background(Ej.page)) {
        AppBar {
            Spacer(Modifier.width(60.dp))
            Text("eJanata", color = Color.White, fontSize = 33.sp, textAlign = TextAlign.Center, modifier = Modifier.weight(1f))
            Box(Modifier.size(60.dp).clickable(onClick = viewModel::signOut), contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Filled.Logout, "Log out", tint = Color.White, modifier = Modifier.size(32.dp))
            }
            Spacer(Modifier.width(14.dp))
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (tab) {
                0 -> AccountsTab(skin, ui, viewModel, notInDemo)
                1 -> TransfersTab(ui, onTransfer, notInDemo)
                else -> MoreTab(skin, ui, viewModel)
            }
        }
        BottomBar(tab, onTab = { tab = it })
    }
}

@Composable
private fun AccountsTab(skin: Skin, ui: Ui, viewModel: MainViewModel, notInDemo: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Box(Modifier.fillMaxWidth().height(52.dp).background(Ej.band).padding(start = 32.dp, end = 16.dp), contentAlignment = Alignment.CenterStart) {
            Text(
                buildAnnotatedString {
                    append(greeting())
                    append(" ")
                    withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(ui.user?.name.orEmpty()) }
                },
                color = Color.White, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
        GreyBar("Bank Account", "Balance")
        AccountRow(ui.user, notInDemo)
        HorizontalDivider(thickness = 1.dp, color = Ej.rule)
        ui.error?.let { ErrorNote(it, Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp)) }
        if (ui.card == null) VerifyBanner(skin, ui, viewModel::setUp, Modifier.padding(16.dp))
    }
}

private fun greeting(): String = when (Calendar.getInstance().get(Calendar.HOUR_OF_DAY)) {
    in 0..11 -> "Good Morning,"
    in 12..16 -> "Good Afternoon,"
    else -> "Good Evening,"
}

/** The grey heading row of eJanata's lists. */
@Composable
private fun GreyBar(left: String, right: String? = null) {
    Row(Modifier.fillMaxWidth().height(39.dp).background(Ej.bar).padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(left, color = Ej.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        right?.let { Text(it, color = Ej.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold) }
    }
}

/** The customer's account: the name as the account title, the member ID as the account number; the balance is behind "Tap Here". */
@Composable
private fun AccountRow(user: Backend.User?, notInDemo: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(70.dp).padding(start = 18.dp, end = 18.dp)) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(user?.name.orEmpty().uppercase(), color = Ej.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(8.dp))
            Text(accountNumber(user?.memberId), color = Ej.muted, fontSize = 15.sp, maxLines = 1)
        }
        TapHere(notInDemo, Modifier.align(Alignment.Bottom).padding(bottom = 12.dp))
    }
}

@Composable
private fun TapHere(onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier.width(179.dp).height(33.dp).clip(CircleShape).background(Ej.blue).clickable(onClick = onClick)) {
        Box(Modifier.align(Alignment.CenterStart).padding(start = 4.dp).size(26.dp).clip(CircleShape).background(Ej.taka), contentAlignment = Alignment.Center) {
            Text("৳", color = Color(0xFF0A7FA6), fontSize = 17.sp, fontWeight = FontWeight.Bold)
        }
        Text("Tap Here", color = Color.White, fontSize = 18.sp, modifier = Modifier.align(Alignment.Center))
    }
}

/** "0100012345678": Janata's 13-digit form, a fixed branch prefix, then the 8-digit member ID. */
private fun accountNumber(memberId: String?): String = "01000" + memberId.orEmpty().padStart(8, '0')

@Composable
private fun VerifyBanner(skin: Skin, ui: Ui, onVerify: () -> Unit, modifier: Modifier = Modifier) {
    val text = cardBanner(skin, ui.user, "This phone is not verified yet", "Get your ${skin.cardTitle} card to approve transfers on this phone.", "Verify this phone")
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Ej.tint).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(text.title, color = Ej.ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
        Text(text.body, color = Ej.ink, fontSize = 14.sp)
        text.button?.let { BlueButton(it, enabled = !ui.busy, onClick = onVerify, modifier = Modifier.fillMaxWidth(), busy = ui.busy) }
    }
}

@Composable
private fun ErrorNote(message: String, modifier: Modifier = Modifier) {
    Text(message, color = Ej.error, fontSize = 14.sp, modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ej.errorBackground).padding(12.dp))
}

/** eJanata's ways to send money (TransferKind, Skin.kt). */
private val jbTransfer = TransferKind("Janata Bank Transfer", "transfer", "Transfer to", listOf(KindField("payee", "Beneficiary account", numeric = true), amountField))
private val jbOtherBank = TransferKind(
    "Other Bank Transfer", "transfer", "Transfer to",
    listOf(KindField("bank", "Bank", options = otherBanks), KindField("payee", "Beneficiary account", numeric = true), amountField),
)
private val jbMobileWallet = TransferKind(
    "Mobile Wallet", "transfer", "Send to",
    listOf(KindField("provider", "Mobile wallet", options = mobileWallets), KindField("payee", "Wallet number", numeric = true), amountField),
)
private val jbTransfers = listOf(jbTransfer, jbOtherBank, jbMobileWallet)

/** The transfer types. A transfer between the customer's own accounts is not part of the demo (it has one account). */
@Composable
private fun TransfersTab(ui: Ui, onTransfer: (TransferKind) -> Unit, notInDemo: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        GreyBar("Fund Transfer")
        ListRow(jbTransfer.title, "To another Janata Bank account") { onTransfer(jbTransfer) }
        ListRow("Own Account Transfer", "Between your own accounts", notInDemo)
        ListRow(jbOtherBank.title, "BEFTN, NPSB or RTGS") { onTransfer(jbOtherBank) }
        ListRow(jbMobileWallet.title, "Send to a mobile wallet") { onTransfer(jbMobileWallet) }
        ui.error?.let { ErrorNote(it, Modifier.padding(16.dp)) }
    }
}

@Composable
private fun ListRow(title: String, subtitle: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(70.dp).clickable(onClick = onClick).padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Ej.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            Text(subtitle, color = Ej.muted, fontSize = 14.sp)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ej.inactive, modifier = Modifier.size(28.dp))
    }
    HorizontalDivider(thickness = 1.dp, color = Ej.rule)
}

@Composable
private fun MoreTab(skin: Skin, ui: Ui, viewModel: MainViewModel) {
    var confirmReset by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        GreyBar("Profile")
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp)) {
            Text(ui.user?.name.orEmpty(), color = Ej.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Text(accountNumber(ui.user?.memberId), color = Ej.muted, fontSize = 15.sp)
        }
        GreyBar("This phone")
        Column(Modifier.padding(16.dp)) {
            val card = ui.card
            if (card != null) VerifiedCard(skin, card) else VerifyBanner(skin, ui, viewModel::setUp)
            Spacer(Modifier.height(24.dp))
            BlueButton("Log out", enabled = true, onClick = viewModel::signOut, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            TextAction("Reset this app", onClick = { confirmReset = true })
        }
    }

    if (confirmReset) {
        JanataDialog {
            Text("Reset this app?", color = Ej.blue, fontSize = 20.sp, fontWeight = FontWeight.Medium)
            Text("Your card is deleted from this phone and you are logged out. ${skin.organisation} gives you a new card when you log in again.", color = Ej.ink, fontSize = 15.sp)
            BlueButton("Reset", enabled = true, onClick = { confirmReset = false; viewModel.reset() }, modifier = Modifier.fillMaxWidth())
            TextAction("Keep", onClick = { confirmReset = false })
        }
    }
}

/** The 12iD card in the wallet: what Janata Bank issued to this phone. */
@Composable
private fun VerifiedCard(skin: Skin, card: Credential) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Brush.linearGradient(listOf(Ej.blue, Ej.band))).padding(18.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.VerifiedUser, null, tint = Color.White, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(8.dp))
            Text(skin.cardTitle, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Medium)
        }
        skin.attributeLabels.forEach { (name, label) -> card.attributes[name]?.let { Text("$label: $it", color = Color.White.copy(alpha = 0.92f), fontSize = 14.sp) } }
        card.expiresAtEpochSeconds?.let { Text(if (card.isExpired()) "Expired" else "Valid until ${formatDate(it)}", color = Color.White.copy(alpha = 0.75f), fontSize = 13.sp) }
    }
}

/** eJanata's bottom bar. */
@Composable
private fun BottomBar(tab: Int, onTab: (Int) -> Unit) {
    Row(Modifier.zIndex(1f).fillMaxWidth().shadow(6.dp).background(Color.White).navigationBarsPadding().height(64.dp)) {
        NavItem("Accounts", Icons.Filled.AccountBalance, tab == 0) { onTab(0) }
        NavItem("Transfers", Icons.Filled.Repeat, tab == 1) { onTab(1) }
        NavItem("More", Icons.Filled.MoreHoriz, tab == 2) { onTab(2) }
    }
}

@Composable
private fun RowScope.NavItem(label: String, icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    val color = if (selected) Ej.blue else Ej.inactive
    Column(Modifier.weight(1f).fillMaxHeight().clickable(onClick = onClick), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Icon(icon, null, tint = color, modifier = Modifier.size(30.dp))
        Text(label, color = color, fontSize = 16.sp, maxLines = 1, softWrap = false)
    }
}

// ---- Janata Bank Transfer ----

@Composable
private fun InnerScreen(title: String, onBack: (() -> Unit)?, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(Ej.page)) {
        AppBar {
            if (onBack != null) {
                Box(Modifier.size(56.dp).clickable(onClick = onBack), contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Color.White, modifier = Modifier.size(26.dp))
                }
            } else {
                Spacer(Modifier.width(18.dp))
            }
            Text(title, color = Color.White, fontSize = 24.sp)
        }
        Column(
            Modifier.fillMaxSize().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            content = content,
        )
    }
}

@Composable
private fun TransferForm(transfer: TransferKind, ui: Ui, onStart: (Map<String, String>) -> Unit, onBack: () -> Unit) {
    val values = remember(transfer) { mutableStateMapOf<String, String>() }
    val ready = !ui.busy && transfer.fields.all { !values[it.key].isNullOrBlank() }
    InnerScreen(transfer.title, onBack) {
        Text("From account", color = Ej.muted, fontSize = 14.sp)
        FromAccount(ui.user)
        Text(transfer.toLabel, color = Ej.muted, fontSize = 14.sp)
        WhiteCard {
            Spacer(Modifier.height(8.dp))
            transfer.fields.forEach { field ->
                Spacer(Modifier.height(8.dp))
                if (field.options.isNotEmpty()) LinePick(values[field.key], { values[field.key] = it }, field.label, field.options)
                else LineField(values[field.key].orEmpty(), { values[field.key] = it }, field.label, numeric = field.numeric)
            }
            Spacer(Modifier.height(22.dp))
        }
        ui.error?.let { ErrorNote(it) }
        Spacer(Modifier.height(8.dp))
        BlueButton("Next", enabled = ready, onClick = { onStart(values.toMap() + ("kind" to transfer.title)) }, modifier = Modifier.fillMaxWidth(), busy = ui.busy)
    }
}

/** A line field that opens a list to choose from (the bank, the mobile wallet). */
@Composable
private fun LinePick(value: String?, onPick: (String) -> Unit, hint: String, options: List<String>) {
    var open by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Box {
            Row(Modifier.fillMaxWidth().height(44.dp).clickable { open = true }, verticalAlignment = Alignment.CenterVertically) {
                Text(value ?: hint, fontSize = 18.sp, color = if (value != null) Color.Black else Ej.hint, modifier = Modifier.weight(1f))
                Icon(Icons.Filled.ArrowDropDown, null, tint = Ej.muted, modifier = Modifier.size(28.dp))
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = Color.White) {
                options.forEach { option ->
                    DropdownMenuItem(text = { Text(option, fontSize = 16.sp, color = Ej.ink) }, onClick = { onPick(option); open = false })
                }
            }
        }
        Spacer(Modifier.height(5.dp))
        HorizontalDivider(thickness = 1.dp, color = Ej.underline)
    }
}

@Composable
private fun FromAccount(user: Backend.User?) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color.White).border(1.dp, Ej.rule, RoundedCornerShape(12.dp)).padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(user?.name.orEmpty().uppercase(), color = Ej.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(accountNumber(user?.memberId), color = Ej.muted, fontSize = 14.sp)
    }
}

@Composable
private fun TransferWaiting(skin: Skin, ui: Ui, screen: Screen.ActionWaiting, onCancel: () -> Unit) {
    InnerScreen(jbTransfers.of(screen.details).title, null) {
        Facts(jbTransfers.of(screen.details).rows(screen.details))
        Spacer(Modifier.height(12.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(24.dp), color = Ej.blue, strokeWidth = 2.5.dp)
            Spacer(Modifier.width(12.dp))
            Text(screen.message, color = Ej.ink, fontSize = 15.sp)
        }
        ui.error?.let { ErrorNote(it) }
        TextAction("Cancel", onClick = onCancel)
    }
}

@Composable
private fun ApprovalSheet(skin: Skin, details: Map<String, String>, request: ProofRequest, ui: Ui, onApprove: () -> Unit, onDecline: () -> Unit) {
    val faceCheck = request.biometric?.status == BiometricStatus.Pending
    // It is the bank's own app: what the bank sees of its own customer's card needs no mention here.
    JanataDialog {
        Icon(Icons.Outlined.VerifiedUser, null, tint = Ej.blue, modifier = Modifier.size(40.dp))
        Text(jbTransfers.of(details).confirm, color = Ej.blue, fontSize = 20.sp, fontWeight = FontWeight.Medium)
        Facts(jbTransfers.of(details).rows(details))
        if (faceCheck) FaceNote(skin, request.biometric?.attemptsRemaining)
        ui.error?.let { Text(it, color = Ej.error, fontSize = 14.sp) }
        BlueButton(if (faceCheck) "Check my face and approve" else "Approve", enabled = !ui.busy, onClick = onApprove, modifier = Modifier.fillMaxWidth(), busy = ui.busy)
        TextAction("Decline", enabled = !ui.busy, onClick = onDecline)
    }
}

@Composable
private fun TransferDone(skin: Skin, ui: Ui, screen: Screen.ActionDone, onDone: () -> Unit) {
    val transfer = jbTransfers.of(screen.details)
    InnerScreen(transfer.title, onDone) {
        Spacer(Modifier.height(12.dp))
        Box(
            // Not approved is grey, not red: declining is the customer's choice, not an error.
            Modifier.align(Alignment.CenterHorizontally).size(76.dp).clip(CircleShape).background(if (screen.approved) Ej.blue else DECLINED_GREY),
            contentAlignment = Alignment.Center,
        ) {
            Icon(if (screen.approved) Icons.Rounded.Check else Icons.Rounded.Close, null, tint = Color.White, modifier = Modifier.size(44.dp))
        }
        Text(
            if (screen.approved) transfer.approved else transfer.declined,
            color = Ej.ink, fontSize = 20.sp, fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
        )
        Facts(transfer.rows(screen.details))
        ui.error?.let { ErrorNote(it) }
        Spacer(Modifier.height(8.dp))
        BlueButton("Done", enabled = true, onClick = onDone, modifier = Modifier.fillMaxWidth())
    }
}
