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
    /** The plain screens in MainActivity.kt, coloured by the skin. */
    Standard,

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

object Skins {
    val default = Skin(
        id = "default",
        name = "12iD reference",
        style = SkinStyle.Standard,
        organisation = "Acme Bank",
        tagline = "Approve with your phone, not with a code",
        primary = Color(0xFF1F3A5F),
        onPrimary = Color.White,
        ink = Color(0xFF1B1B1F),
        cardTitle = "Verified customer",
        attributeLabels = linkedMapOf("fullName" to "Name", "memberId" to "Customer ID", "level" to "KYC level"),
        action = ActionSkin(
            type = "transfer",
            button = "Send money",
            title = "Send money",
            fields = listOf(ActionField("amount", "Amount (BDT)", numeric = true), ActionField("payee", "To")),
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

    val all = listOf(default, mtbNeo, janata)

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

/** The action's details with the skin's labels; the amount is written as Taka. */
internal fun detailRows(skin: Skin, details: Map<String, String>): List<Pair<String, String>> =
    skin.action.fields.mapNotNull { field -> details[field.key]?.let { field.label.removeSuffix(" (BDT)") to if (field.key == "amount") taka(it) else it } }

internal fun taka(amount: String): String =
    amount.toLongOrNull()?.let { "BDT " + NumberFormat.getIntegerInstance(Locale.forLanguageTag("en-IN")).format(it) } ?: amount
