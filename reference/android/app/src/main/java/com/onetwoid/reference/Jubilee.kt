package com.onetwoid.reference

import android.app.Activity
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.AccountBalance
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.NorthEast
import androidx.compose.material.icons.rounded.SouthWest
import androidx.compose.material.icons.rounded.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.onetwoid.sdk.BiometricStatus
import com.onetwoid.sdk.CredentialOffer
import com.onetwoid.sdk.ProofRequest
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Locale

/*
 * The Jubilee Islami Digital Bank skin: the bank's own look, designed for this demo (not a copy of an
 * existing app), with this app's two flows in it. The card is issued after sign-in (photo, then the
 * card, with the face check where the bank uses it); Send money is approved with the card. Only the
 * look is here. A request from the bank's website, its staff or a cash machine is approved on the same
 * screens. The flows are MainViewModel's and the SDK calls Wallet.kt's.
 *
 * The backend keeps no accounts, so the balance, the recent transactions and the recent recipients are
 * a demo's fixed figures. The account number shown is the last four digits of the member ID. Controls
 * outside these flows show "Not part of this demo". The font is Plus Jakarta Sans, bundled
 * (OFL-PlusJakartaSans.txt).
 */

private object Jb {
    val accent = Color(0xFF2160E0)
    val navy = Color(0xFF0F2C66)
    val page = Color(0xFFF2F5FA)
    val ink = Color(0xFF0E1B33)
    val body = Color(0xFF44506A)
    val muted = Color(0xFF5B6780)
    val placeholder = Color(0xFF8A94A8)
    val line = Color(0xFFE1E7F2)
    val hairline = Color(0xFFEEF2F8)
    val outline = Color(0xFFD5DCE8)
    val tint = Color(0xFFE7EEFC)
    val avatar = Color(0xFFDCE6FA)
    val field = Color(0xFFF7F9FC)
    val track = Color(0xFFDCE3EE)
    val disabled = Color(0xFFC9D3E4)
    val illustration = Color(0xFFB9C9EC)
    val declined = Color(0xFF44506A)
    val declinedHalo = Color(0xFFE4E8EF)
    val noteText = Color(0xFF2A3550)
    val error = Color(0xFFB3261E)
    val errorBackground = Color(0xFFFCEDEC)
}

/** How the bank calls itself in its own screens. */
private const val BANK = "Jubilee Islami"

/** Bundled: some phones (MIUI) replace the system font with one that ignores Medium and Bold. */
private val Jakarta = FontFamily(
    Font(R.font.plus_jakarta_sans_regular, FontWeight.Normal),
    Font(R.font.plus_jakarta_sans_medium, FontWeight.Medium),
    Font(R.font.plus_jakarta_sans_semibold, FontWeight.SemiBold),
    Font(R.font.plus_jakarta_sans_bold, FontWeight.Bold),
)

private fun jakarta(): Typography = Typography().run {
    fun TextStyle.j() = copy(fontFamily = Jakarta)
    Typography(
        displayLarge = displayLarge.j(), displayMedium = displayMedium.j(), displaySmall = displaySmall.j(),
        headlineLarge = headlineLarge.j(), headlineMedium = headlineMedium.j(), headlineSmall = headlineSmall.j(),
        titleLarge = titleLarge.j(), titleMedium = titleMedium.j(), titleSmall = titleSmall.j(),
        bodyLarge = bodyLarge.j().copy(letterSpacing = 0.sp), bodyMedium = bodyMedium.j().copy(letterSpacing = 0.sp), bodySmall = bodySmall.j(),
        labelLarge = labelLarge.j(), labelMedium = labelMedium.j(), labelSmall = labelSmall.j(),
    )
}

/** The demo's fixed figures (see the note at the top). */
private const val BALANCE = "2,48,350.00"

private data class Payee(val name: String, val account: String) {
    val first get() = name.substringBefore(' ')
}

private val recentPayees = listOf(
    Payee("Karim Ahmed", "2050110044172"),
    Payee("Nasrin Sultana", "2050110088236"),
    Payee("Tanvir Islam", "2050110031509"),
    Payee("Ayesha Rahman", "2050110067024"),
)

/** A recent recipient by name; a shop comes with its own (backend/src/web.ts). */
private fun payeeName(details: Map<String, String>): String? = payeeFor(details["payee"])?.name ?: details["payeeName"]

private fun payeeFor(account: String?): Payee? = account?.filter(Char::isDigit)?.let { digits -> recentPayees.firstOrNull { it.account == digits } }

/** "2050 1100 4417 2". */
private fun spaced(account: String): String = account.filter(Char::isDigit).chunked(4).joinToString(" ")

/** "2,48,350": Taka amounts are grouped the Indian way. */
private fun grouped(digits: String): String = digits.toLongOrNull()?.let { NumberFormat.getIntegerInstance(Locale.forLanguageTag("en-IN")).format(it) } ?: digits

private fun initials(name: String?): String =
    name.orEmpty().split(' ').filter { it.isNotBlank() }.take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "?" }

private fun lastFour(memberId: String?): String = memberId.orEmpty().takeLast(4)

@Composable
fun JubileeApp(viewModel: MainViewModel, skin: Skin) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val notInDemo: () -> Unit = {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            snackbar.showSnackbar("Not part of this demo")
        }
    }
    // The card screen says "Step 2 of 2" only when the photo was step 1 in this verification.
    var photoStep by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(ui.screen) {
        if (ui.screen is Screen.Photo) photoStep = true
        if (ui.screen is Screen.Home || ui.screen is Screen.SignIn) photoStep = false
    }

    // Requests that start on the website or at the staff: looked for only while the app is on the screen.
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                viewModel.checkForAsk()
                delay(3_000)
            }
        }
    }

    val activity = LocalContext.current as ComponentActivity
    val offer = ui.offer
    val waiting = ui.screen as? Screen.ActionWaiting
    val request = if (waiting != null) ui.request else null

    MaterialTheme(colorScheme = lightColorScheme(primary = Jb.accent, onPrimary = Color.White, background = Jb.page, surface = Color.White), typography = jakarta()) {
        SystemBarIcons(lightIcons = (ui.screen is Screen.SignIn || ui.screen is Screen.Scan) && offer == null)
        Box(Modifier.fillMaxSize().background(Jb.page)) {
            when {
                // The offer and the approval are the bank's questions: each has a whole screen, which only its buttons leave.
                offer != null -> CardOffer(skin, offer, ui, photoStep, onAccept = { viewModel.acceptOffer(activity) }, onDecline = viewModel::declineOffer)
                request != null && waiting != null -> Approve(skin, waiting.details, waiting.ask, request, ui, onApprove = { viewModel.approveRequest(activity) }, onDecline = viewModel::declineRequest)
                else -> when (val screen = ui.screen) {
                    Screen.SignIn -> SignIn(ui, viewModel::signIn)
                    is Screen.Working -> Working(screen.message)
                    Screen.Photo -> PhotoStep(ui, viewModel::submitPhoto, onClose = viewModel::backHome)
                    Screen.Home -> Home(skin, ui, viewModel, notInDemo)
                    Screen.Scan -> ScanStep(viewModel::scanned, onClose = viewModel::backHome)
                    Screen.ActionForm -> SendMoney(ui, viewModel::startAction, viewModel::backHome)
                    is Screen.ActionWaiting -> Waiting(screen, ui, viewModel::backHome)
                    is Screen.ActionDone -> TransferResult(skin, ui, screen, onDone = viewModel::backHome, onTryAgain = viewModel::openActionForm)
                }
            }
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 88.dp))
        }
        BackHandler(enabled = offer != null || request != null) {}
        BackHandler(enabled = offer == null && request == null && (ui.screen is Screen.ActionForm || ui.screen is Screen.ActionDone || ui.screen is Screen.Photo || ui.screen is Screen.Scan), onBack = viewModel::backHome)
    }
}

/** Dark status-bar icons on the light screens, white ones on the navy sign-in screen. */
@Composable
private fun SystemBarIcons(lightIcons: Boolean) {
    val view = LocalView.current
    if (view.isInEditMode) return
    SideEffect {
        val window = (view.context as Activity).window
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !lightIcons
            isAppearanceLightNavigationBars = true
        }
    }
}

// ---- Shared pieces ----

/** The bank's mark: an eight-point star, two squares with one turned by 45°. */
@Composable
private fun StarMark(size: Dp, color: Color = Color.White, stroke: Dp = 1.5.dp) {
    Canvas(Modifier.size(size)) { drawStar(center, this.size.minDimension / 2, color, stroke.toPx()) }
}

private fun DrawScope.drawStar(center: Offset, side: Float, color: Color, stroke: Float, alpha: Float = 1f) {
    val topLeft = Offset(center.x - side / 2, center.y - side / 2)
    drawRect(color, topLeft, Size(side, side), alpha = alpha, style = Stroke(stroke))
    rotate(45f, center) { drawRect(color, topLeft, Size(side, side), alpha = alpha, style = Stroke(stroke)) }
}

/** The faint star pattern on the navy surfaces; [fade] makes it grow from nothing on the left. */
private fun Modifier.starPattern(fade: Boolean = true): Modifier = drawBehind {
    val step = 44.dp.toPx()
    val side = 18.dp.toPx()
    val stroke = 1.dp.toPx()
    var y = 0f
    while (y < size.height) {
        var x = 0f
        while (x < size.width) {
            val c = Offset(x + step / 2, y + step / 2)
            val alpha = if (fade) 0.09f * (c.x / size.width).coerceIn(0f, 1f) else 0.08f
            drawStar(c, side, Color.White, stroke, alpha)
            x += step
        }
        y += step
    }
}

/** A navy card with the star pattern: the balance card and the verified customer card. */
@Composable
private fun NavyCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(Jb.navy).starPattern().padding(22.dp),
        content = content,
    )
}

@Composable
private fun BankLine(right: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        StarMark(22.dp)
        Spacer(Modifier.width(8.dp))
        Text(BANK, color = Color.White, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        right()
    }
}

@Composable
private fun PrimaryButton(text: String, onClick: () -> Unit, enabled: Boolean = true, busy: Boolean = false, icon: ImageVector? = null) {
    val active = enabled && !busy
    Box(
        Modifier.fillMaxWidth().height(56.dp).clip(CircleShape).background(if (enabled || busy) Jb.accent else Jb.disabled)
            .clickable(enabled = active, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (busy) {
            CircularProgressIndicator(Modifier.size(24.dp), color = Color.White, strokeWidth = 2.5.dp)
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                icon?.let {
                    Icon(it, null, tint = if (enabled) Color.White else Jb.muted, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(10.dp))
                }
                Text(text, color = if (enabled) Color.White else Jb.muted, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun SecondaryButton(text: String, onClick: () -> Unit, enabled: Boolean = true) {
    Box(
        Modifier.fillMaxWidth().height(52.dp).clip(CircleShape).background(Color.White).border(1.dp, Jb.outline, CircleShape)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (enabled) Jb.ink else Jb.muted, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** A round 44 dp button with an outline, for the header. */
@Composable
private fun RoundButton(icon: ImageVector, description: String, onClick: () -> Unit, badge: Boolean = false) {
    Box(Modifier.size(44.dp).clip(CircleShape).background(Color.White).border(1.dp, Jb.line, CircleShape).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, description, tint = Jb.ink, modifier = Modifier.size(20.dp))
        if (badge) Box(Modifier.align(Alignment.TopEnd).offset(x = (-11).dp, y = 10.dp).size(9.dp).clip(CircleShape).background(Color.White).padding(1.5.dp).clip(CircleShape).background(Jb.accent))
    }
}

@Composable
private fun ErrorNote(message: String, modifier: Modifier = Modifier) {
    Text(
        message, color = Jb.error, fontSize = 13.5.sp,
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Jb.errorBackground).padding(horizontal = 14.dp, vertical = 12.dp),
    )
}

/** A tinted note with an icon: the face check, before the card and before an approval. */
@Composable
private fun FaceNote(attemptsRemaining: Int?, lead: String) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Jb.tint).padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(36.dp).clip(RoundedCornerShape(12.dp)).background(Color.White), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.Face, null, tint = Jb.accent, modifier = Modifier.size(20.dp))
        }
        Spacer(Modifier.width(12.dp))
        Text(
            "$lead: look at the camera for a few seconds." + (attemptsRemaining?.let { " Attempts left: $it." } ?: ""),
            color = Jb.noteText, fontSize = 13.sp, lineHeight = 19.sp,
        )
    }
}

/** A white card of label/value rows. */
@Composable
private fun Facts(rows: List<Pair<String, String>>) {
    if (rows.isEmpty()) return
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White).border(1.dp, Jb.line, RoundedCornerShape(18.dp)).padding(horizontal = 16.dp, vertical = 4.dp)) {
        rows.forEachIndexed { i, (label, value) ->
            if (i > 0) HorizontalDivider(color = Jb.hairline)
            Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = Jb.muted, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
                Text(value, color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** "Step 1 of 2" and its two-part bar; [onClose] adds a close button on the left. */
@Composable
private fun Steps(step: Int, onClose: (() -> Unit)?) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth().height(44.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onClose != null) RoundButton(Icons.Outlined.Close, "Close", onClose)
            Spacer(Modifier.weight(1f))
            Text("Step $step of 2", color = Jb.muted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            repeat(2) { i -> Box(Modifier.weight(1f).height(4.dp).clip(CircleShape).background(if (i < step) Jb.accent else Jb.track)) }
        }
    }
}

/**
 * A screen with a scrolling body and buttons fixed at the bottom, both clear of the system bars and
 * the keyboard.
 */
@Composable
private fun PageWithButtons(body: @Composable ColumnScope.() -> Unit, buttons: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(Jb.page).statusBarsPadding().navigationBarsPadding().imePadding()) {
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(24.dp),
            content = body,
        )
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = buttons)
    }
}

@Composable
private fun Title(text: String, sub: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(text, color = Jb.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp, lineHeight = 30.sp)
        sub?.let { Text(it, color = Jb.body, fontSize = 14.5.sp, lineHeight = 22.sp) }
    }
}

/** A field in a rounded box; its outline turns blue while it has focus or text. */
@Composable
private fun BoxField(
    value: String,
    onValue: (String) -> Unit,
    placeholder: String,
    leading: ImageVector,
    keyboardType: KeyboardType = KeyboardType.Text,
    hidden: Boolean = false,
    background: Color = Color.White,
    trailing: (@Composable () -> Unit)? = null,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    BasicTextField(
        value = value,
        onValueChange = onValue,
        singleLine = true,
        textStyle = TextStyle(fontFamily = Jakarta, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = Jb.ink),
        cursorBrush = SolidColor(Jb.accent),
        visualTransformation = if (hidden) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        interactionSource = interaction,
        modifier = Modifier.fillMaxWidth(),
        decorationBox = { inner ->
            Row(
                Modifier.fillMaxWidth().height(52.dp).clip(RoundedCornerShape(16.dp)).background(background)
                    .border(1.5.dp, if (focused || value.isNotEmpty()) Jb.accent else Jb.line, RoundedCornerShape(16.dp))
                    .padding(start = 16.dp, end = if (trailing != null) 6.dp else 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(leading, null, tint = Jb.muted, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(placeholder, color = Jb.placeholder, fontSize = 15.sp)
                    inner()
                }
                trailing?.invoke()
            }
        },
    )
}

@Composable
private fun FieldLabel(text: String) {
    Text(text, color = Jb.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun Avatar(text: String, size: Dp = 44.dp, fontSize: TextUnit = 15.sp) {
    Box(Modifier.size(size).clip(CircleShape).background(Jb.avatar), contentAlignment = Alignment.Center) {
        Text(text, color = Jb.navy, fontSize = fontSize, fontWeight = FontWeight.Bold)
    }
}

// ---- Sign in ----

@Composable
private fun SignIn(ui: Ui, onSignIn: (String, String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var showCode by rememberSaveable { mutableStateOf(false) }
    val ready = name.isNotBlank() && code.isNotBlank()

    Column(Modifier.fillMaxSize().background(Jb.navy).starPattern(fade = false).imePadding()) {
        Column(
            Modifier.fillMaxWidth().statusBarsPadding().height(280.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Box(Modifier.size(76.dp).clip(RoundedCornerShape(24.dp)).background(Color.White.copy(alpha = 0.12f)).border(1.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(24.dp)), contentAlignment = Alignment.Center) {
                StarMark(40.dp, stroke = 2.dp)
            }
            Spacer(Modifier.height(16.dp))
            Text(BANK, color = Color.White, fontSize = 26.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp)
            Spacer(Modifier.height(6.dp))
            Text("DIGITAL BANK", color = Color.White.copy(alpha = 0.8f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 2.sp)
        }
        Column(Modifier.weight(1f).fillMaxWidth().clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)).background(Color.White).navigationBarsPadding()) {
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 32.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Title("Sign in", "Use your name and the access code $BANK gave you.")
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FieldLabel("Your name")
                    BoxField(name, { name = it }, "e.g. Rafiq Hasan", Icons.Outlined.Person, background = Jb.field)
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FieldLabel("Access code")
                    BoxField(
                        code, { code = it }, "Access code", Icons.Outlined.Lock,
                        keyboardType = KeyboardType.Password, hidden = !showCode, background = Jb.field,
                        trailing = {
                            Box(Modifier.size(40.dp).clip(CircleShape).clickable { showCode = !showCode }, contentAlignment = Alignment.Center) {
                                Icon(
                                    if (showCode) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                                    if (showCode) "Hide access code" else "Show access code",
                                    tint = Jb.muted, modifier = Modifier.size(20.dp),
                                )
                            }
                        },
                    )
                    demoAccessCode?.let { demo ->
                        // Tapping the hint fills the field.
                        Text(
                            "Demo access code: $demo",
                            color = Jb.muted, fontSize = 13.sp,
                            modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { code = demo }.padding(vertical = 4.dp),
                        )
                    }
                }
                ui.error?.let { ErrorNote(it) }
            }
            Box(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 20.dp, top = 4.dp)) {
                PrimaryButton("Sign in", onClick = { onSignIn(name, code) }, enabled = ready, busy = ui.busy)
            }
        }
    }
}

// ---- Waiting ----

@Composable
private fun Working(message: String) {
    Column(
        Modifier.fillMaxSize().background(Jb.page).padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        CircularProgressIndicator(Modifier.size(64.dp), color = Jb.accent, trackColor = Jb.track, strokeWidth = 6.dp)
        Spacer(Modifier.height(24.dp))
        Text(message, color = Jb.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text("This takes a few seconds.", color = Jb.muted, fontSize = 14.sp, textAlign = TextAlign.Center)
    }
}

// ---- Verification: the photo on file, then the card ----

@Composable
private fun PhotoStep(ui: Ui, onPhoto: (ByteArray) -> Unit, onClose: () -> Unit) {
    var problem by remember { mutableStateOf<String?>(null) }
    val takePhoto = rememberPhotoTaker(onPhoto) { problem = it }
    PageWithButtons(
        body = {
            Steps(1, onClose)
            FaceFrame(Modifier.align(Alignment.CenterHorizontally))
            Title("Take a photo of your face", "$BANK keeps a photo of each customer. Before important steps, we compare your face with it to make sure it is you.")
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                photoTips.forEach { tip ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(20.dp).clip(CircleShape).background(Jb.tint), contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Check, null, tint = Jb.accent, modifier = Modifier.size(14.dp))
                        }
                        Spacer(Modifier.width(12.dp))
                        Text(tip, color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
            (problem ?: ui.error)?.let { ErrorNote(it) }
        },
        buttons = {
            PrimaryButton("Take my photo", onClick = { problem = null; takePhoto() }, busy = ui.busy, icon = Icons.Outlined.PhotoCamera)
        },
    )
}

/** A head and shoulders in a camera frame, with the oval the face goes in. */
@Composable
private fun FaceFrame(modifier: Modifier = Modifier) {
    Box(modifier.size(220.dp, 240.dp).clip(RoundedCornerShape(32.dp)).background(Jb.tint), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(180.dp, 200.dp)) {
            val s = size.width / 180f
            fun p(x: Float, y: Float) = Offset(x * s, y * s)
            val corner = Stroke(4 * s, cap = androidx.compose.ui.graphics.StrokeCap.Round)
            listOf(
                Path().apply { moveTo(20 * s, 46 * s); lineTo(20 * s, 30 * s); quadraticTo(20 * s, 20 * s, 30 * s, 20 * s); lineTo(46 * s, 20 * s) },
                Path().apply { moveTo(134 * s, 20 * s); lineTo(150 * s, 20 * s); quadraticTo(160 * s, 20 * s, 160 * s, 30 * s); lineTo(160 * s, 46 * s) },
                Path().apply { moveTo(160 * s, 154 * s); lineTo(160 * s, 170 * s); quadraticTo(160 * s, 180 * s, 150 * s, 180 * s); lineTo(134 * s, 180 * s) },
                Path().apply { moveTo(46 * s, 180 * s); lineTo(30 * s, 180 * s); quadraticTo(20 * s, 180 * s, 20 * s, 170 * s); lineTo(20 * s, 154 * s) },
            ).forEach { drawPath(it, Jb.accent, style = corner) }
            drawOval(Jb.illustration, p(56f, 46f), Size(68 * s, 84 * s))
            drawPath(
                Path().apply { moveTo(36 * s, 180 * s); cubicTo(40 * s, 152 * s, 62 * s, 136 * s, 90 * s, 136 * s); cubicTo(118 * s, 136 * s, 140 * s, 152 * s, 144 * s, 180 * s); close() },
                Jb.illustration,
            )
            drawOval(Jb.accent, p(44f, 32f), Size(92 * s, 112 * s), style = Stroke(2 * s, pathEffect = PathEffect.dashPathEffect(floatArrayOf(6 * s, 6 * s))))
        }
    }
}

@Composable
private fun CardOffer(skin: Skin, offer: CredentialOffer, ui: Ui, photoStep: Boolean, onAccept: () -> Unit, onDecline: () -> Unit) {
    val faceCheck = offer.biometric?.status == BiometricStatus.Pending
    PageWithButtons(
        body = {
            if (photoStep) Steps(2, onClose = null)
            Title("Your ${skin.cardTitle.lowercase()} card", "$BANK adds this card to your phone. You use it to approve payments, not a code.")
            CustomerCard(
                skin,
                name = offer.attributes["fullName"] ?: ui.user?.name.orEmpty(),
                customerId = offer.attributes["memberId"] ?: ui.user?.memberId,
                level = offer.attributes["level"],
                validity = null,
            )
            if (faceCheck) FaceNote(offer.biometric?.attemptsRemaining, "First we check it is you")
            ui.error?.let { ErrorNote(it) }
        },
        buttons = {
            PrimaryButton(if (faceCheck) "Check my face" else "Add card", onClick = onAccept, busy = ui.busy, icon = if (faceCheck) Icons.Outlined.Face else null)
            SecondaryButton("Not now", onClick = onDecline, enabled = !ui.busy)
        },
    )
}

/** The card as the customer sees it: on the offer, and on Profile once it is on the phone. */
@Composable
private fun CustomerCard(skin: Skin, name: String, customerId: String?, level: String?, validity: String?) {
    NavyCard(Modifier.height(210.dp)) {
        BankLine {
            Row(
                Modifier.clip(CircleShape).background(Color.White.copy(alpha = 0.14f)).padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.VerifiedUser, null, tint = Color.White, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text(skin.cardTitle, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        Spacer(Modifier.weight(1f))
        Text("Name", color = Color.White.copy(alpha = 0.78f), fontSize = 12.5.sp)
        Spacer(Modifier.height(4.dp))
        Text(name, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.weight(1f))
        Row(horizontalArrangement = Arrangement.spacedBy(32.dp)) {
            customerId?.let { CardFact(skin.attributeLabels["memberId"] ?: "Customer ID", it) }
            level?.let { CardFact(skin.attributeLabels["level"] ?: "KYC level", it) }
            validity?.let { CardFact("Valid until", it) }
        }
    }
}

@Composable
private fun CardFact(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(label, color = Color.White.copy(alpha = 0.78f), fontSize = 12.sp)
        Text(value, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

// ---- Home and Profile ----

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Home(skin: Skin, ui: Ui, viewModel: MainViewModel, notInDemo: () -> Unit) {
    var tab by rememberSaveable { mutableStateOf(0) }
    var verifySheet by rememberSaveable { mutableStateOf(false) }
    val verified = ui.card != null
    // Sending money and paying bills need the card; without it they open the verification sheet.
    // A card held for approval needs no explaining sheet: the banner's "Check again" asks the backend straight away.
    val onVerify: () -> Unit = { if (ui.user?.cardAwaitsApproval == true) viewModel.setUp() else verifySheet = true }
    val needsCard: (() -> Unit) -> () -> Unit = { action -> { if (verified) action() else onVerify() } }

    Column(Modifier.fillMaxSize().background(Jb.page)) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (tab) {
                0 -> HomeTab(skin, ui, verified, onSend = needsCard(viewModel::openActionForm), onPayBills = needsCard(notInDemo), onVerify = onVerify, notInDemo = notInDemo)
                else -> ProfileTab(skin, ui, viewModel, onVerify = onVerify)
            }
        }
        BottomNav(tab, onHome = { tab = 0 }, onProfile = { tab = 3 }, onScan = needsCard(viewModel::openScanner), notInDemo)
    }

    if (verifySheet) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(onDismissRequest = { verifySheet = false }, sheetState = sheetState, containerColor = Color.White) {
            VerifySheet(
                onStart = { verifySheet = false; viewModel.setUp() },
                onNotNow = { verifySheet = false },
            )
        }
    }
}

@Composable
private fun VerifySheet(onStart: () -> Unit, onNotNow: () -> Unit) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 24.dp, end = 24.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(56.dp).clip(RoundedCornerShape(18.dp)).background(Jb.tint), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.VerifiedUser, null, tint = Jb.accent, modifier = Modifier.size(28.dp))
            }
            Text("Verify your identity", color = Jb.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Sending money and paying bills need a verified account. It takes about a minute.", color = Jb.body, fontSize = 14.sp, lineHeight = 21.sp)
        }
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            SheetStep(1, "Take a selfie", "A quick photo of your face")
            SheetStep(2, "Get your verified customer card", "Saved on this phone. You approve payments with it, not with a code.")
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            PrimaryButton("Start verification", onClick = onStart)
            Box(Modifier.fillMaxWidth().height(44.dp).clip(CircleShape).clickable(onClick = onNotNow), contentAlignment = Alignment.Center) {
                Text("Not now", color = Jb.body, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun SheetStep(number: Int, title: String, sub: String) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.size(28.dp).clip(CircleShape).background(Jb.accent), contentAlignment = Alignment.Center) {
            Text("$number", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.padding(top = 3.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, color = Jb.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Text(sub, color = Jb.muted, fontSize = 13.sp, lineHeight = 19.sp)
        }
    }
}

@Composable
private fun HomeTab(skin: Skin, ui: Ui, verified: Boolean, onSend: () -> Unit, onPayBills: () -> Unit, onVerify: () -> Unit, notInDemo: () -> Unit) {
    var hidden by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().statusBarsPadding().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
            Avatar(initials(ui.user?.name))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Assalamu Alaikum", color = Jb.muted, fontSize = 12.5.sp)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(ui.user?.name.orEmpty(), color = Jb.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (verified) {
                        Spacer(Modifier.width(6.dp))
                        Icon(Icons.Rounded.Verified, "Verified customer", tint = Jb.accent, modifier = Modifier.size(18.dp))
                    }
                }
            }
            Spacer(Modifier.width(12.dp))
            RoundButton(Icons.Outlined.Notifications, "Notifications", notInDemo, badge = true)
        }

        ui.error?.let { ErrorNote(it) }

        NavyCard(Modifier.height(200.dp)) {
            BankLine { Text("DIGITAL BANK", color = Color.White.copy(alpha = 0.78f), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.7.sp) }
            Spacer(Modifier.weight(1f))
            Text("Available balance", color = Color.White.copy(alpha = 0.78f), fontSize = 13.sp)
            Spacer(Modifier.height(6.dp))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("BDT", color = Color.White.copy(alpha = 0.82f), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.alignByBaseline())
                Spacer(Modifier.width(8.dp))
                Text(if (hidden) "••••••" else BALANCE, color = Color.White, fontSize = 32.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.6).sp, modifier = Modifier.alignByBaseline().weight(1f))
                Box(Modifier.size(44.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.12f)).clickable { hidden = !hidden }, contentAlignment = Alignment.Center) {
                    Icon(if (hidden) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility, if (hidden) "Show balance" else "Hide balance", tint = Color.White, modifier = Modifier.size(20.dp))
                }
            }
            Spacer(Modifier.weight(1f))
            Row(Modifier.fillMaxWidth()) {
                Text("Savings account", color = Color.White.copy(alpha = 0.82f), fontSize = 13.sp, modifier = Modifier.weight(1f))
                Text("•••• ${lastFour(ui.user?.memberId)}", color = Color.White.copy(alpha = 0.82f), fontSize = 13.sp, letterSpacing = 1.sp)
            }
        }

        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            QuickAction("Send money", Icons.Rounded.NorthEast, primary = true, onClick = onSend)
            QuickAction("Add money", Icons.Rounded.SouthWest, onClick = notInDemo)
            QuickAction("Pay bills", Icons.AutoMirrored.Outlined.ReceiptLong, onClick = onPayBills)
            QuickAction("Statement", Icons.Outlined.Description, onClick = notInDemo)
        }

        if (!verified) VerifyBanner(skin, ui, onVerify)

        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Recent transactions", color = Jb.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                Text("See all", color = Jb.accent, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = notInDemo).padding(horizontal = 4.dp, vertical = 6.dp))
            }
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White).border(1.dp, Jb.line, RoundedCornerShape(18.dp)).padding(horizontal = 16.dp)) {
                TransactionRow(Icons.Rounded.NorthEast, "Karim Ahmed", "Transfer · Today, 10:42", "− 5,000")
                HorizontalDivider(color = Jb.hairline)
                TransactionRow(Icons.Rounded.SouthWest, "Salary", "Received · 27 Nov, 09:00", "+ 85,000", incoming = true)
                HorizontalDivider(color = Jb.hairline)
                TransactionRow(Icons.Outlined.Bolt, "Electricity bill", "Bill payment · 25 Nov, 18:15", "− 2,340")
                HorizontalDivider(color = Jb.hairline)
                TransactionRow(Icons.Outlined.PhoneAndroid, "Mobile recharge", "Top-up · 24 Nov, 20:30", "− 500")
            }
        }
    }
}

@Composable
private fun RowScope.QuickAction(label: String, icon: ImageVector, primary: Boolean = false, onClick: () -> Unit) {
    Column(
        Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).clickable(onClick = onClick).padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val circle = Modifier.size(56.dp).clip(CircleShape)
        Box(
            if (primary) circle.background(Jb.accent) else circle.background(Color.White).border(1.dp, Jb.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, null, tint = if (primary) Color.White else Jb.accent, modifier = Modifier.size(22.dp))
        }
        Text(label, color = Jb.ink, fontSize = 12.5.sp, fontWeight = if (primary) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, softWrap = false)
    }
}

@Composable
private fun VerifyBanner(skin: Skin, ui: Ui, onVerify: () -> Unit) {
    val text = cardBanner(skin, ui.user, "Verify your identity", "Needed to send money", "Verify")
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Jb.tint).padding(horizontal = 16.dp, vertical = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(44.dp).clip(RoundedCornerShape(14.dp)).background(Color.White), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.VerifiedUser, null, tint = Jb.accent, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(text.title, color = Jb.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold)
            Text(text.body, color = Jb.body, fontSize = 12.5.sp)
        }
        text.button?.let { button ->
            Spacer(Modifier.width(8.dp))
            Box(Modifier.height(44.dp).clip(CircleShape).background(Jb.accent).clickable(enabled = !ui.busy, onClick = onVerify).padding(horizontal = 20.dp), contentAlignment = Alignment.Center) {
                Text(button, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun TransactionRow(icon: ImageVector, title: String, sub: String, amount: String, incoming: Boolean = false) {
    Row(Modifier.fillMaxWidth().height(60.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp).clip(RoundedCornerShape(12.dp)).background(if (incoming) Jb.tint else Jb.page), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = if (incoming) Jb.accent else Jb.ink, modifier = Modifier.size(18.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            Text(sub, color = Jb.muted, fontSize = 12.sp, maxLines = 1)
        }
        Text(amount, color = if (incoming) Jb.accent else Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun ProfileTab(skin: Skin, ui: Ui, viewModel: MainViewModel, onVerify: () -> Unit) {
    var confirmDelete by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().statusBarsPadding().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text("Profile", color = Jb.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.height(48.dp).padding(top = 10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Avatar(initials(ui.user?.name), size = 56.dp, fontSize = 18.sp)
            Spacer(Modifier.width(14.dp))
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(ui.user?.name.orEmpty(), color = Jb.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                Text("Customer ID ${ui.user?.memberId.orEmpty()}", color = Jb.muted, fontSize = 13.sp)
            }
        }
        ui.error?.let { ErrorNote(it) }
        val card = ui.card
        if (card != null) {
            CustomerCard(
                skin,
                name = card.attributes["fullName"] ?: ui.user?.name.orEmpty(),
                customerId = card.attributes["memberId"] ?: ui.user?.memberId,
                level = card.attributes["level"],
                validity = card.expiresAtEpochSeconds?.let { if (card.isExpired()) "Expired" else formatDate(it) },
            )
        } else {
            VerifyBanner(skin, ui, onVerify)
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            SecondaryButton("Log out", onClick = viewModel::signOut)
            Box(Modifier.fillMaxWidth().height(44.dp).clip(CircleShape).clickable { confirmDelete = true }, contentAlignment = Alignment.Center) {
                Text("Delete my account", color = Jb.error, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = Color.White,
            title = { Text("Delete your account?", color = Jb.ink, fontWeight = FontWeight.Bold) },
            text = { Text("Your card is deleted from this phone, and $BANK deletes your name, photo and transfers. You can sign in again later as a new customer.", color = Jb.body) },
            confirmButton = { TextButton(onClick = { confirmDelete = false; viewModel.deleteAccount() }) { Text("Delete", color = Jb.error, fontWeight = FontWeight.SemiBold) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Keep", color = Jb.body, fontWeight = FontWeight.SemiBold) } },
        )
    }
}

@Composable
private fun BottomNav(tab: Int, onHome: () -> Unit, onProfile: () -> Unit, onScan: () -> Unit, notInDemo: () -> Unit) {
    Column(Modifier.fillMaxWidth().background(Color.White)) {
        HorizontalDivider(color = Jb.line)
        Row(Modifier.fillMaxWidth().navigationBarsPadding().height(72.dp).padding(horizontal = 8.dp)) {
            NavItem("Home", Icons.Outlined.Home, tab == 0, onHome)
            NavItem("Payments", Icons.Outlined.SwapHoriz, false, notInDemo)
            Column(
                Modifier.weight(1f).fillMaxHeight().clickable(onClick = onScan),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Box(Modifier.size(44.dp).clip(CircleShape).background(Jb.accent), contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.QrCodeScanner, null, tint = Color.White, modifier = Modifier.size(24.dp))
                }
                Spacer(Modifier.height(2.dp))
                Text("Scan", color = Jb.accent, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
            NavItem("Accounts", Icons.Outlined.CreditCard, false, notInDemo)
            NavItem("Profile", Icons.Outlined.Person, tab == 3, onProfile)
        }
    }
}

@Composable
private fun RowScope.NavItem(label: String, icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    val color = if (selected) Jb.accent else Jb.muted
    Column(
        Modifier.weight(1f).fillMaxHeight().clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(Modifier.size(52.dp, 30.dp).clip(CircleShape).background(if (selected) Jb.tint else Color.Transparent), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = color, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.height(4.dp))
        Text(label, color = color, fontSize = 11.5.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
    }
}

// ---- Scan ----

/** The camera over the whole screen, with a frame to hold the code in and a way out. */
@Composable
private fun ScanStep(onCode: (String) -> Boolean, onClose: () -> Unit) {
    var notOurs by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    if (notOurs) LaunchedEffect(Unit) {
        delay(3_000)
        notOurs = false
    }
    ScanScreen(
        message = problem ?: if (notOurs) "This is not a $BANK code." else null,
        onClose = onClose,
        camera = { QrScanner(onText = { text -> onCode(text).also { opened -> if (!opened) notOurs = true } }, onProblem = { problem = it }) },
    )
}

@Composable
private fun ScanScreen(message: String?, onClose: () -> Unit, camera: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        camera()
        // Darker around the frame. The camera reads the whole picture: the frame only shows where to point.
        Canvas(Modifier.fillMaxSize()) {
            val side = size.width * 0.72f
            val corner = CornerRadius(28.dp.toPx())
            val at = Offset((size.width - side) / 2, (size.height - side) * 0.42f)
            val frame = Path().apply { addRoundRect(RoundRect(Rect(at, Size(side, side)), corner)) }
            clipPath(frame, ClipOp.Difference) { drawRect(Color.Black.copy(alpha = 0.55f)) }
            drawRoundRect(Color.White, at, Size(side, side), corner, style = Stroke(3.dp.toPx()))
        }
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                RoundButton(Icons.Outlined.Close, "Close", onClose)
                Text("Scan a code", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, modifier = Modifier.weight(1f).padding(end = 44.dp))
            }
            Spacer(Modifier.weight(1f))
            if (message != null) ErrorNote(message)
            Spacer(Modifier.height(16.dp))
            Text("Point the camera at the code on our website, on a cash machine or in a shop.", color = Color.White, fontSize = 15.sp, lineHeight = 22.sp, textAlign = TextAlign.Center)
            Spacer(Modifier.height(24.dp))
        }
    }
}

// ---- Send money ----

@Composable
private fun SendMoney(ui: Ui, onStart: (Map<String, String>) -> Unit, onBack: () -> Unit) {
    var account by rememberSaveable { mutableStateOf("") }
    var amount by rememberSaveable { mutableStateOf("") }
    val payee = payeeFor(account)
    val ready = account.any(Char::isDigit) && (amount.toLongOrNull() ?: 0L) > 0

    PageWithButtons(
        body = {
            Row(Modifier.fillMaxWidth().height(44.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundButton(Icons.AutoMirrored.Outlined.ArrowBack, "Back", onBack)
                Spacer(Modifier.width(12.dp))
                Text("Send money", color = Jb.ink, fontSize = 19.sp, fontWeight = FontWeight.Bold)
            }

            Row(
                Modifier.fillMaxWidth().height(72.dp).clip(RoundedCornerShape(18.dp)).background(Color.White).border(1.dp, Jb.line, RoundedCornerShape(18.dp)).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(44.dp).clip(RoundedCornerShape(14.dp)).background(Jb.navy), contentAlignment = Alignment.Center) { StarMark(22.dp) }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("From", color = Jb.muted, fontSize = 12.sp)
                    Text("Savings account · •••• ${lastFour(ui.user?.memberId)}", color = Jb.ink, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("Balance", color = Jb.muted, fontSize = 12.sp)
                    Text(BALANCE.substringBefore('.'), color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("To", color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                BoxField(account, { account = it.filter { c -> c.isDigit() || c == ' ' } }, "Beneficiary account number", Icons.Outlined.AccountBalance, keyboardType = KeyboardType.Number)
                Row(Modifier.height(18.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (payee != null) {
                        Icon(Icons.Rounded.Verified, null, tint = Jb.accent, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(payee.name, color = Jb.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                        Text(" · $BANK", color = Jb.muted, fontSize = 12.5.sp)
                    } else {
                        Text("Or pick someone you sent money to before", color = Jb.muted, fontSize = 12.5.sp)
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    recentPayees.forEach { p ->
                        val picked = payee == p
                        Column(
                            Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).clickable { account = spaced(p.account) }.padding(vertical = 4.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(Modifier.size(52.dp).clip(CircleShape).border(2.dp, if (picked) Jb.accent else Color.Transparent, CircleShape).padding(4.dp), contentAlignment = Alignment.Center) {
                                Box(Modifier.matchParentSize().clip(CircleShape).background(if (picked) Jb.avatar else Jb.tint), contentAlignment = Alignment.Center) {
                                    Text(initials(p.name), color = Jb.navy, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            Text(p.first, color = Jb.ink, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Amount", color = Jb.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                AmountField(amount, onAmount = { amount = it })
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("1000", "5000", "10000", "20000").forEach { value ->
                        val picked = amount == value
                        Box(
                            Modifier.weight(1f).height(40.dp).clip(CircleShape).background(if (picked) Jb.accent else Color.White)
                                .border(1.dp, if (picked) Jb.accent else Jb.line, CircleShape).clickable { amount = value },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(grouped(value), color = if (picked) Color.White else Jb.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
            ui.error?.let { ErrorNote(it) }
        },
        buttons = {
            Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.VerifiedUser, null, tint = Jb.muted, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(6.dp))
                Text("You approve the transfer on this phone next", color = Jb.muted, fontSize = 12.5.sp)
            }
            PrimaryButton(
                "Continue",
                onClick = { onStart(mapOf("payee" to account.filter(Char::isDigit), "amount" to amount)) },
                enabled = ready, busy = ui.busy,
            )
        },
    )
}

/** BDT and the amount in large type, grouped as it is typed (2,48,350). */
@Composable
private fun AmountField(digits: String, onAmount: (String) -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val shown = grouped(digits)
    BasicTextField(
        value = TextFieldValue(shown, TextRange(shown.length)),
        onValueChange = { onAmount(it.text.filter(Char::isDigit).trimStart('0').take(9)) },
        singleLine = true,
        textStyle = TextStyle(fontFamily = Jakarta, fontSize = 30.sp, fontWeight = FontWeight.Bold, color = Jb.ink, letterSpacing = (-0.6).sp),
        cursorBrush = SolidColor(Jb.accent),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        interactionSource = interaction,
        modifier = Modifier.fillMaxWidth(),
        decorationBox = { inner ->
            Row(
                Modifier.fillMaxWidth().height(72.dp).clip(RoundedCornerShape(16.dp)).background(Color.White)
                    .border(1.5.dp, if (focused || digits.isNotEmpty()) Jb.accent else Jb.line, RoundedCornerShape(16.dp)).padding(horizontal = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("BDT", color = Jb.muted, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.width(10.dp))
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (digits.isEmpty()) Text("0", color = Jb.placeholder, fontSize = 30.sp, fontWeight = FontWeight.Bold)
                    inner()
                }
            }
        },
    )
}

// ---- The approval and its result ----

@Composable
private fun Waiting(screen: Screen.ActionWaiting, ui: Ui, onCancel: () -> Unit) {
    PageWithButtons(
        body = {
            Spacer(Modifier.height(72.dp))
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(Modifier.size(64.dp), color = Jb.accent, trackColor = Jb.track, strokeWidth = 6.dp)
                Spacer(Modifier.height(24.dp))
                Text(screen.message, color = Jb.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
            }
            if (screen.details.containsKey("amount")) Facts(transferRows(screen.details))
            ui.error?.let { ErrorNote(it) }
        },
        buttons = { SecondaryButton("Cancel", onClick = onCancel) },
    )
}

/** Amount, recipient (a recent one by name), their account and the customer's own. A cash withdrawal has no recipient. */
private fun transferRows(details: Map<String, String>, user: Backend.User? = null): List<Pair<String, String>> {
    val account = details["payee"].orEmpty()
    return listOfNotNull(
        details["amount"]?.let { "Amount" to "BDT ${grouped(it)}" },
        payeeName(details)?.let { "To" to it },
        if (account.isEmpty()) null else "To account" to spaced(account),
        user?.let { "From" to "Savings account · •••• ${lastFour(it.memberId)}" },
    )
}

/** What a request from outside is about: a sign-in, a staff check or cash. A payment has its own heading (Approve). */
@Composable
private fun AskHeading(ask: Backend.Ask, wording: AskSkin) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.padding(bottom = 6.dp).size(64.dp).clip(CircleShape).background(Jb.avatar), contentAlignment = Alignment.Center) {
            val icon = when (ask.type) {
                "staffCheck" -> Icons.Outlined.VerifiedUser
                "cashWithdrawal" -> Icons.Outlined.Payments
                else -> Icons.Outlined.Lock
            }
            Icon(icon, null, tint = Jb.navy, modifier = Modifier.size(28.dp))
        }
        Text(wording.question, color = Jb.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp, lineHeight = 30.sp, textAlign = TextAlign.Center)
        Text(if (ask.scanned) wording.scannedBody else wording.body, color = Jb.body, fontSize = 15.sp, lineHeight = 22.sp, textAlign = TextAlign.Center)
        ask.details["amount"]?.let { BigAmount(it) }
    }
}

@Composable
private fun BigAmount(amount: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("BDT", color = Jb.muted, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.alignByBaseline())
        Spacer(Modifier.width(8.dp))
        Text(grouped(amount), color = Jb.ink, fontSize = 36.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.7).sp, modifier = Modifier.alignByBaseline())
    }
}

@Composable
private fun Approve(skin: Skin, details: Map<String, String>, ask: Backend.Ask?, request: ProofRequest, ui: Ui, onApprove: () -> Unit, onDecline: () -> Unit) {
    val wording = ask?.let { skin.asks[it.type] }
    val faceCheck = request.biometric?.status == BiometricStatus.Pending
    val account = details["payee"].orEmpty()
    val payee = payeeName(details)
    PageWithButtons(
        body = {
            Box(Modifier.fillMaxWidth().height(44.dp), contentAlignment = Alignment.Center) {
                Text(if (ask == null) skin.action.confirm else if (ask.type == skin.action.type) wording?.question.orEmpty() else BANK, color = Jb.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            }
            if (ask != null && wording != null && ask.type != skin.action.type) AskHeading(ask, wording)
            else Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.padding(bottom = 8.dp)) {
                    if (payee != null) {
                        Avatar(initials(payee), size = 64.dp, fontSize = 20.sp)
                    } else {
                        Box(Modifier.size(64.dp).clip(CircleShape).background(Jb.avatar), contentAlignment = Alignment.Center) {
                            Icon(Icons.Outlined.AccountBalance, null, tint = Jb.navy, modifier = Modifier.size(28.dp))
                        }
                    }
                    Box(
                        Modifier.align(Alignment.BottomEnd).offset(x = 2.dp, y = 2.dp).size(26.dp).clip(CircleShape).background(Jb.page).padding(3.dp).clip(CircleShape).background(Jb.accent),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.NorthEast, null, tint = Color.White, modifier = Modifier.size(12.dp))
                    }
                }
                Text("You are sending", color = Jb.muted, fontSize = 13.sp)
                BigAmount(details["amount"].orEmpty())
                Text(
                    if (payee != null) "to $payee" else "to account ${spaced(account)}",
                    color = Jb.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
                )
                if (wording != null) Text(if (ask.scanned) wording.scannedBody else wording.body, color = Jb.body, fontSize = 14.sp, lineHeight = 20.sp, textAlign = TextAlign.Center)
            }
            if (account.isNotEmpty()) Facts(listOf("To account" to spaced(account), "From" to "Savings account · •••• ${lastFour(ui.user?.memberId)}"))
            if (faceCheck) FaceNote(request.biometric?.attemptsRemaining, "$BANK first checks it is you")
            ui.error?.let { ErrorNote(it) }
        },
        buttons = {
            PrimaryButton(if (faceCheck) "Check my face and approve" else "Approve", onClick = onApprove, busy = ui.busy, icon = if (faceCheck) Icons.Outlined.Face else null)
            SecondaryButton("Decline", onClick = onDecline, enabled = !ui.busy)
        },
    )
}

@Composable
private fun TransferResult(skin: Skin, ui: Ui, screen: Screen.ActionDone, onDone: () -> Unit, onTryAgain: () -> Unit) {
    val payee = payeeName(screen.details)
    val wording = screen.ask?.let { skin.asks[it.type] }
    val amount = screen.details["amount"]?.let { "BDT ${grouped(it)}" }
    PageWithButtons(
        body = {
            Spacer(Modifier.height(56.dp))
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.size(120.dp).clip(CircleShape).background(if (screen.approved) Jb.avatar else Jb.declinedHalo), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(80.dp).clip(CircleShape).background(if (screen.approved) Jb.accent else Jb.declined), contentAlignment = Alignment.Center) {
                        Icon(if (screen.approved) Icons.Rounded.Check else Icons.Rounded.Close, null, tint = Color.White, modifier = Modifier.size(40.dp))
                    }
                }
                Spacer(Modifier.height(28.dp))
                Text(if (screen.approved) wording?.approved ?: skin.action.approved else wording?.declined ?: skin.action.declined, color = Jb.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Spacer(Modifier.height(8.dp))
                Text(
                    if (wording != null) { if (screen.approved) wording.approvedBody else wording.declinedBody }
                    else if (screen.approved) "${amount ?: "Your money"} is on its way to ${payee ?: "account ${spaced(screen.details["payee"].orEmpty())}"}."
                    else "No money was sent. Your balance is unchanged.",
                    color = Jb.body, fontSize = 15.sp, lineHeight = 22.sp, textAlign = TextAlign.Center,
                )
            }
            if (screen.details.containsKey("amount")) Facts(transferRows(screen.details, ui.user))
            ui.error?.let { ErrorNote(it) }
        },
        buttons = {
            PrimaryButton("Done", onClick = onDone)
            // A request from outside is tried again where it started.
            if (!screen.approved && screen.ask == null) SecondaryButton("Try again", onClick = onTryAgain)
        },
    )
}
