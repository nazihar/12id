package org.hyperledger.ariesframework.problemreports.messages
import kotlinx.serialization.Serializable
import org.hyperledger.ariesframework.agent.decorators.ThreadDecorator

@Serializable
class CredentialProblemReportMessage private constructor() : BaseProblemReportMessage(
    // See: https://github.com/hyperledger/aries-cloudagent-python/blob/main/aries_cloudagent/protocols/issue_credential/v1_0/messages/credential_problem_report.py // ktlint-disable max-line-length
    DescriptionOptions(
        "Issuance abandoned",
        "issuance-abandoned",
    ),
    null,
) {
    constructor(threadId: String) : this() {
        thread = ThreadDecorator(threadId)
        type = Companion.type
    }
    companion object {
        const val type = "https://didcomm.org/issue-credential/1.0/problem-report"
    }

    /** 12id fork change (F13): nothing answers a decline, and an exchange the other side no longer has must not make it fail. */
    override fun requestResponse(): Boolean {
        return false
    }
}
