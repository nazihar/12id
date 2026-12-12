package com.onetwoid.reference

import android.content.Context
import androidx.annotation.FontRes
import androidx.compose.ui.graphics.Color
import java.text.NumberFormat
import java.util.Locale

/**
 * Everything that makes the app look like one organisation's app. The wallet code (Wallet.kt) and the
 * backend calls (Backend.kt) are the same for every skin; a new client is a new entry in [Skins].
 */
data class Skin(
    val id: String,
    /** The name in the skin chooser at first launch. */
    val name: String,
    /** Which set of screens draws it: the standard ones (MainActivity.kt), or a client's own look. */
    val style: SkinStyle,
    val organisation: String,
    val tagline: String,
    val primary: Color,
    val onPrimary: Color,
    /** Body text; with [primary], [onPrimary] and [font] it also colours the face-check screens (Wallet.verifyFace). */
    val ink: Color,
    /** The skin's own font, if it has one. */
    @FontRes val font: Int? = null,
    /** What the credential is called in this app. */
    val cardTitle: String,
    /** Credential attribute → the label shown on the card, in this order. Attributes not listed are not shown. */
    val attributeLabels: Map<String, String>,
    val action: ActionSkin,
)

enum class SkinStyle {
    /** The plain screens in MainActivity.kt, coloured by the skin. No built-in skin uses them; a new client starts from them. */
    Standard,

    /** Jubilee Islami Digital Bank's own look, designed for this demo (Jubilee.kt). */
    Jubilee,

    /** A copy of MTB's own app, MTB Neo (MtbNeo.kt). */
    MtbNeo,

    /** A copy of Janata Bank's own app, eJanata (Janata.kt). */
    Janata,
}

/** The one thing the user does that needs their proof. `type` is the action's name in the backend's tenant.json. */
data class ActionSkin(
    val type: String,
    val button: String,
    val title: String,
    val fields: List<ActionField>,
    val confirm: String,
    val approved: String,
    val declined: String,
)

data class ActionField(val key: String, val label: String, val numeric: Boolean = false)

/**
 * One of a copied bank app's ways to send money (MTB Neo's MFS Transfer, eJanata's Mobile Wallet…). To the
 * backend each is the skin's one action ([ActionSkin.type]): the same proof template and the same face-check
 * rule on the amount. The detail "kind" (the [title]) tells them apart, in the app and on the console's
 * Exchanges page. A field with [KindField.options] is picked from a list.
 */
internal data class TransferKind(val title: String, val noun: String, val toLabel: String, val fields: List<KindField>) {
    val confirm get() = "Approve $noun"
    val approved get() = "${noun.replaceFirstChar(Char::uppercase)} approved"
    val declined get() = "${noun.replaceFirstChar(Char::uppercase)} not approved"

    /** The details with their labels, in the form's order; the amount is written as Taka. */
    fun rows(details: Map<String, String>): List<Pair<String, String>> =
        fields.mapNotNull { field -> details[field.key]?.let { field.label.removeSuffix(" (BDT)") to if (field.key == "amount") taka(it) else it } }
}

internal data class KindField(val key: String, val label: String, val numeric: Boolean = false, val options: List<String> = emptyList())

/** The kind the details are of; an action from before there were kinds is the first one. */
internal fun List<TransferKind>.of(details: Map<String, String>): TransferKind = firstOrNull { it.title == details["kind"] } ?: first()

internal val amountField = KindField("amount", "Amount (BDT)", numeric = true)
internal val otherBanks = listOf("BRAC Bank", "City Bank", "Dutch-Bangla Bank", "Eastern Bank", "Islami Bank Bangladesh", "Sonali Bank")
internal val mobileWallets = listOf("bKash", "Nagad", "Rocket", "Upay")

object Skins {
    val jubilee = Skin(
        id = "jubilee",
        name = "Jubilee Islami",
        style = SkinStyle.Jubilee,
        organisation = "Jubilee Islami Digital Bank",
        tagline = "Digital Bank",
        primary = Color(0xFF2160E0),
        onPrimary = Color.White,
        ink = Color(0xFF0E1B33),
        font = R.font.plus_jakarta_sans_regular,
        cardTitle = "Verified customer",
        attributeLabels = linkedMapOf("fullName" to "Name", "memberId" to "Customer ID", "level" to "KYC level"),
        action = ActionSkin(
            type = "transfer",
            button = "Send money",
            title = "Send money",
            fields = listOf(ActionField("payee", "Beneficiary account", numeric = true), ActionField("amount", "Amount (BDT)", numeric = true)),
            confirm = "Approve transfer",
            approved = "Transfer approved",
            declined = "Transfer not approved",
        ),
    )

    val mtbNeo = Skin(
        id = "mtb-neo",
        name = "MTB Neo",
        style = SkinStyle.MtbNeo,
        organisation = "MTB",
        tagline = "MTB Neo",
        primary = Color(0xFF0A8A78),
        onPrimary = Color.White,
        ink = Color(0xFF2E2E2E),
        font = R.font.outfit_regular,
        cardTitle = "MTB Neo verified customer",
        attributeLabels = linkedMapOf("fullName" to "Name", "memberId" to "Customer ID", "level" to "KYC level"),
        action = ActionSkin(
            type = "transfer",
            button = "MTB Transfer",
            title = "MTB Transfer",
            fields = listOf(ActionField("payee", "Beneficiary account", numeric = true), ActionField("amount", "Amount (BDT)", numeric = true)),
            confirm = "Approve transfer",
            approved = "Transfer approved",
            declined = "Transfer not approved",
        ),
    )

    val janata = Skin(
        id = "janata",
        name = "eJanata",
        style = SkinStyle.Janata,
        organisation = "Janata Bank",
        tagline = "Digital Banking For Janata",
        primary = Color(0xFF0099CC),
        onPrimary = Color.White,
        ink = Color(0xFF1C1C1C),
        font = R.font.roboto_regular,
        cardTitle = "eJanata verified customer",
        attributeLabels = linkedMapOf("fullName" to "Name", "memberId" to "Customer ID", "level" to "KYC level"),
        action = ActionSkin(
            type = "transfer",
            button = "Janata Bank Transfer",
            title = "Fund Transfer",
            fields = listOf(ActionField("payee", "Beneficiary account", numeric = true), ActionField("amount", "Amount (BDT)", numeric = true)),
            confirm = "Approve transfer",
            approved = "Transfer approved",
            declined = "Transfer not approved",
        ),
    )

    val all = listOf(jubilee, mtbNeo, janata)

    /**
     * The skin is chosen once, at the first launch, and kept: a client who is shown the demo never sees
     * the other skins. It has its own preferences file, so "Reset this app" (Backend.forget) keeps it;
     * only clearing the app's data or reinstalling asks again.
     */
    fun chosen(context: Context): Skin? =
        prefs(context).getString("skin", null)?.let { id -> all.firstOrNull { it.id == id } }

    fun choose(context: Context, skin: Skin) {
        prefs(context).edit().putString("skin", skin.id).commit()
    }

    private fun prefs(context: Context) = context.getSharedPreferences("skin", Context.MODE_PRIVATE)
}

/** The result icon of a transfer that was not approved, in the copied skins (MtbNeo.kt, Janata.kt). */
internal val DECLINED_GREY = Color(0xFF6B7280)

/**
 * What the bank skins' "verify this phone" banner says (MtbNeo.kt, Janata.kt, Jubilee.kt): the skin's own
 * offer, or where a card held for approval stands (Backend.User.credentialState). [button] is null when
 * there is nothing to tap: a rejected card needs the organisation, not the app.
 */
internal class CardBanner(val title: String, val body: String, val button: String?)

internal fun cardBanner(skin: Skin, user: Backend.User?, title: String, body: String, button: String): CardBanner = when {
    user?.cardAwaitsApproval == true -> CardBanner(
        "Waiting for approval",
        "Your ${skin.cardTitle} card is waiting for ${skin.organisation} to approve it. This can take a while; check again later.",
        "Check again",
    )
    user?.cardRejected == true -> CardBanner("Card not approved", "${skin.organisation} did not approve your ${skin.cardTitle} card. Please contact them.", null)
    else -> CardBanner(title, body, button)
}

/** Shown on every skin's photo screen: a usable photo on file makes the later face checks pass. */
internal val photoTips = listOf("Look straight at the camera", "Stand in good light", "Take off sunglasses or a cap")

/** The demo's access code to show on the sign-in screens; null in a build without one (build.gradle, demoAccessCode). */
internal val demoAccessCode: String? get() = BuildConfig.DEMO_ACCESS_CODE.ifBlank { null }

/** The action's details with the skin's labels; the amount is written as Taka. */
internal fun detailRows(skin: Skin, details: Map<String, String>): List<Pair<String, String>> =
    skin.action.fields.mapNotNull { field -> details[field.key]?.let { field.label.removeSuffix(" (BDT)") to if (field.key == "amount") taka(it) else it } }

internal fun taka(amount: String): String =
    amount.toLongOrNull()?.let { "BDT " + NumberFormat.getIntegerInstance(Locale.forLanguageTag("en-IN")).format(it) } ?: amount
