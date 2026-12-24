package com.onetwoid.reference

/**
 * What ties the app to one organisation: its name, what its card is called, the labels of the card's
 * attributes and the wording of the action the card approves. The screens (Jubilee.kt) draw the look;
 * the wallet code (Wallet.kt) and the backend calls (Backend.kt) know nothing of either. Another client
 * is another [Skin] and its own screens.
 */
data class Skin(
    val organisation: String,
    /** What the credential is called in this app. */
    val cardTitle: String,
    /** Credential attribute → the label shown on the card, in this order. Attributes not listed are not shown. */
    val attributeLabels: Map<String, String>,
    val action: ActionSkin,
    /** Requests that start outside the app, by the action's name in the backend's tenant.json. */
    val asks: Map<String, AskSkin>,
)

/** The one thing the user does that needs their proof. `type` is the action's name in the backend's tenant.json. */
data class ActionSkin(
    val type: String,
    val confirm: String,
    val approved: String,
    val declined: String,
)

/** The wording of a request that starts on the website or at the staff. */
data class AskSkin(
    /** The question on the approval screen, and where the request comes from: users decline what they did not start. */
    val question: String,
    val body: String,
    /** The same for a request whose QR code the user scanned: they started it themselves. */
    val scannedBody: String = body,
    val approved: String,
    val approvedBody: String,
    val declined: String,
    val declinedBody: String,
)

object Skins {
    /** Jubilee Islami Digital Bank: a made-up bank, designed for this demo. */
    val jubilee = Skin(
        organisation = "Jubilee Islami Digital Bank",
        cardTitle = "Verified customer",
        attributeLabels = linkedMapOf("fullName" to "Name", "memberId" to "Customer ID", "level" to "KYC level"),
        action = ActionSkin(
            type = "transfer",
            confirm = "Approve transfer",
            approved = "Transfer approved",
            declined = "Transfer not approved",
        ),
        asks = mapOf(
            "webSignIn" to AskSkin(
                question = "Sign in to the website?",
                body = "Someone is signing in to internet banking with your customer ID. Approve only if that is you.",
                scannedBody = "You scanned the code on our website. Approve only if that page is in front of you.",
                approved = "You are signed in",
                approvedBody = "Go on in your browser.",
                declined = "Not signed in",
                declinedBody = "Nobody was signed in to your account.",
            ),
            "staffCheck" to AskSkin(
                question = "Confirm it is you?",
                body = "A member of our staff wants to be sure they are talking to you. Approve only if you are talking to them now.",
                approved = "You are confirmed",
                approvedBody = "Our staff can see that it is you.",
                declined = "Not confirmed",
                declinedBody = "Our staff were not told who you are.",
            ),
            "cashWithdrawal" to AskSkin(
                question = "Withdraw cash?",
                body = "Someone is at a cash machine with your customer ID. Approve only if that is you.",
                scannedBody = "The cash machine pays out as soon as you approve.",
                approved = "Withdrawal approved",
                approvedBody = "Take your cash from the machine.",
                declined = "Withdrawal not approved",
                declinedBody = "No cash was paid out. Your balance is unchanged.",
            ),
            "transfer" to AskSkin(
                question = "Approve payment",
                body = "Started on a website or in a shop. Approve only if that was you.",
                scannedBody = "You scanned the shop's code.",
                approved = "Payment approved",
                approvedBody = "The other screen shows the result too.",
                declined = "Payment not approved",
                declinedBody = "No money was sent. Your balance is unchanged.",
            ),
        ),
    )
}

/**
 * What the "verify this phone" banner says (Jubilee.kt): the screen's own offer, or where a card held for
 * approval stands (Backend.User.credentialState). [button] is null when there is nothing to tap: a
 * rejected card needs the organisation, not the app.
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

/** Shown on the photo screen: a usable photo on file makes the later face checks pass. */
internal val photoTips = listOf("Look straight at the camera", "Stand in good light", "Take off sunglasses or a cap")

/** The demo's access code to show on the sign-in screen; null in a build without one (build.gradle, demoAccessCode). */
internal val demoAccessCode: String? get() = BuildConfig.DEMO_ACCESS_CODE.ifBlank { null }
