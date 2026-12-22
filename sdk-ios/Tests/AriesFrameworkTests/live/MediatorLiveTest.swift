import XCTest
@testable import AriesFramework

/**
 Against a running mediator, so skipped unless its invitations are given (single-use ones, one per wallet):

     TEST_RUNNER_MEDIATOR_INVITATIONS="<url> <url>" xcodebuild test … -only-testing:AriesFrameworkTests/MediatorLiveTest
*/
class MediatorLiveTest: XCTestCase {
    private var agents = [Agent]()

    override func tearDown() async throws {
        for agent in agents {
            try? await agent.reset()
        }
        try await super.tearDown()
    }

    private func makeAgent(_ name: String, _ invitation: String) async throws -> Agent {
        var config = try TestHelper.getBaseConfig(name: name)
        config.publicDidSeed = nil
        config.mediatorConnectionsInvite = invitation
        config.mediatorPollingInterval = 1
        let agent = Agent(agentConfig: config, agentDelegate: nil)
        agents.append(agent)
        try await agent.initialize()
        return agent
    }

    func testTwoWalletsConnectThroughTheMediator() async throws {
        let invitations = (ProcessInfo.processInfo.environment["MEDIATOR_INVITATIONS"] ?? "").split(separator: " ").map(String.init)
        try XCTSkipIf(invitations.count < 2, "MEDIATOR_INVITATIONS is not set")

        let faber = try await makeAgent("live-faber", invitations[0])
        let alice = try await makeAgent("live-alice", invitations[1])
        XCTAssertTrue(faber.isInitialized() && alice.isInitialized())

        // Both sit behind the mediator, so each message is forwarded, queued and picked up.
        let record = try await faber.oob.createInvitation(config: CreateOutOfBandInvitationConfig())
        let (_, connection) = try await alice.oob.receiveInvitation(record.outOfBandInvitation)
        XCTAssertEqual(connection?.state, .Complete)

        let key = try XCTUnwrap(try record.outOfBandInvitation.invitationKey())
        let complete = try await AsyncWaiter.wait { await faber.connectionService.findByInvitationKey(key)?.state == .Complete }
        XCTAssertTrue(complete)

        // A second start goes through the same mediation, without a new invitation.
        try await alice.shutdown()
        try await alice.initialize()
        XCTAssertTrue(alice.isInitialized())
        let waiting = await alice.inboxRepository.getAll()
        XCTAssertTrue(waiting.isEmpty)
    }
}
