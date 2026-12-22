import XCTest
@testable import OneTwoIdSDK

final class MediatorInvitationPolicyTest: XCTestCase {
    func testFirstOnboardingFetchesAnInvitation() {
        XCTAssertEqual(MediatorInvitationPolicy.start(persistedInvitationUrl: nil), .fetchNew)
    }

    func testLaterLaunchesReuseThePersistedInvitationUnchanged() {
        let url = "https://mediator.example/invitation?oob=abc"
        XCTAssertEqual(MediatorInvitationPolicy.start(persistedInvitationUrl: url), .usePersisted(url))
    }

    func testAWalletWithoutOrganisationConnectionsRetriesOnceWithANewInvitation() {
        XCTAssertEqual(MediatorInvitationPolicy.afterMediationFailure(hasOrganisationConnections: false, alreadyRetried: false), .fetchNewAndRetry)
    }

    func testASecondFailureGivesUp() {
        XCTAssertEqual(MediatorInvitationPolicy.afterMediationFailure(hasOrganisationConnections: false, alreadyRetried: true), .giveUp)
    }

    func testAWalletWithOrganisationConnectionsNeverRemediates() {
        XCTAssertEqual(MediatorInvitationPolicy.afterMediationFailure(hasOrganisationConnections: true, alreadyRetried: false), .giveUp)
    }
}
