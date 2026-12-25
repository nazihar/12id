import Foundation

public class ProofCommand {
    let agent: Agent
    let logger = AgentLogger(category: "ProofCommand")
    private let answers = AnswerGuard()

    init(agent: Agent, dispatcher: Dispatcher) {
        self.agent = agent
        registerHandlers(dispatcher: dispatcher)
    }

    func registerHandlers(dispatcher: Dispatcher) {
        dispatcher.registerHandler(handler: RequestPresentationHandler(agent: agent))
        dispatcher.registerHandler(handler: PresentationHandler(agent: agent))
        dispatcher.registerHandler(handler: PresentationAckHandler(agent: agent))
    }

    /**
     Initiate a new presentation exchange as verifier by sending a presentation request message
     to the connection with the specified connection id.

     - Parameters:
        - connectionId: the connection to send the proof request to.
        - proofRequest: the proof request to send.
        - comment: a comment to include in the proof request message.
        - autoAcceptProof: whether to automatically accept the proof message.
     - Returns: a new proof record for the proof exchange.
    */
    public func requestProof(
        connectionId: String,
        proofRequest: ProofRequest,
        comment: String? = nil,
        autoAcceptProof: AutoAcceptProof? = nil) async throws -> ProofExchangeRecord {

        let connection = try await agent.connectionRepository.getById(connectionId)
        let (message, record) = try await agent.proofService.createRequest(
            proofRequest: proofRequest,
            connectionRecord: connection,
            comment: comment,
            autoAcceptProof: autoAcceptProof)

        try await agent.messageSender.send(message: OutboundMessage(payload: message, connection: connection))

        return record
    }

    /**
     Accept a presentation request as prover (by sending a presentation message) to the connection
     associated with the proof record.

     - Parameters:
        - proofRecordId: the id of the proof record for which to accept the request.
        - requestedCredentials: the requested credentials object specifying which credentials to use for the proof.
        - comment: a comment to include in the presentation message.
        - beforeSend: runs when the proof is built; when it throws, the proof is dropped and nothing is sent (12id fork change I22).
     - Returns: proof record associated with the sent presentation message.
    */
    public func acceptRequest(
        proofRecordId: String,
        requestedCredentials: RequestedCredentials,
        comment: String? = nil,
        beforeSend: () async throws -> Void = {}) async throws -> ProofExchangeRecord {

        // 12id fork change (I7): the request is answered once the presentation is sent. Upstream marked it first, so a failed
        // send, or iOS stopping the app at that moment, lost the request.
        return try await answers.answering(proofRecordId) {
            let record = try await agent.proofRepository.getById(proofRecordId)
            let (message, _) = try await agent.proofService.createPresentation(
                proofRecord: record,
                requestedCredentials: requestedCredentials,
                comment: comment,
                markSent: false,
                beforeAnswer: beforeSend)
            return try await sendAnswer(message, record: record, newState: .PresentationSent)
        }
    }

    /**
     12id fork change (I22): does the slow part of answering a request ahead: the ledger reads, the tails file and the revocation
     state, for the credentials that would be selected automatically. Builds no proof and sends nothing.

     - Parameter proofRecordId: the id of the proof record to prepare for.
    */
    public func prepareAnswer(proofRecordId: String) async throws {
        let retrieved = try await getRequestedCredentialsForProofRequest(proofRecordId: proofRecordId)
        let selected = try await agent.proofService.autoSelectCredentialsForProofRequest(retrievedCredentials: retrieved)
        try await agent.proofService.prepareProof(requestedCredentials: selected)
    }

    private func sendAnswer(_ message: AgentMessage, record: ProofExchangeRecord, newState: ProofState) async throws -> ProofExchangeRecord {
        let connection = try await agent.connectionRepository.getById(record.connectionId)
        try await agent.messageSender.send(message: OutboundMessage(payload: message, connection: connection))
        return try await agent.proofService.settleRequest(id: record.id, newState: newState)
    }

    /**
     Decline a presentation request as prover (by sending a presentation problem report message) to the connection
     associated with the proof record.

     - Parameter proofRecordId: the id of the proof record for which to decline the request.
     - Returns: proof record associated with the sent presentation problem report message.
    */
    public func declineRequest(proofRecordId: String) async throws -> ProofExchangeRecord {
        return try await answers.answering(proofRecordId) {
            let record = try await agent.proofRepository.getById(proofRecordId)
            let (message, _) = try await agent.proofService.createPresentationDeclinedProblemReport(proofRecord: record, markSent: false)
            return try await sendAnswer(message, record: record, newState: .Declined)
        }
    }

    /**
     Accept a presentation as verifier (by sending a presentation acknowledgement message) to the connection
     associated with the proof record.

     - Parameter proofRecordId: the id of the proof record for which to accept the presentation.
     - Returns: proof record associated with the sent presentation acknowledgement message.
    */
    public func acceptPresentation(proofRecordId: String) async throws -> ProofExchangeRecord {
        let record = try await agent.proofRepository.getById(proofRecordId)
        let connection = try await agent.connectionRepository.getById(record.connectionId)
        let (message, proofRecord) = try await agent.proofService.createAck(proofRecord: record)
        try await agent.messageSender.send(message: OutboundMessage(payload: message, connection: connection))
        return proofRecord
    }

    /**
     Create a ``RetrievedCredentials`` object. Given input proof request,
     use credentials in the wallet to build indy requested credentials object for proof creation.

     - Parameters proofRecordId: the id of the proof request to get the matching credentials for.
     - Returns: ``RetrievedCredentials`` object.
    */
    public func getRequestedCredentialsForProofRequest(proofRecordId: String) async throws -> RetrievedCredentials {
        let record = try await agent.proofRepository.getById(proofRecordId)
        let proofRequestMessageJson = try await agent.didCommMessageRepository.getAgentMessage(
            associatedRecordId: record.id,
            messageType: RequestPresentationMessage.type)
        let proofRequestMessage = try JSONDecoder().decode(RequestPresentationMessage.self, from: proofRequestMessageJson.data(using: .utf8)!)

        let proofRequestJson = try proofRequestMessage.indyProofRequest()
        let proofRequest = try JSONDecoder().decode(ProofRequest.self, from: proofRequestJson.data(using: .utf8)!)

        return try await agent.proofService.getRequestedCredentialsForProofRequest(proofRequest: proofRequest)
    }

}
