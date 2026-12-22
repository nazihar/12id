import XCTest
@testable import AriesFramework
@testable import OneTwoIdSDK

final class MappersTest: XCTestCase {
    private let credDef = "JLNRNkS44QeUoJnwt4gKQh:3:CL:61:default"

    private func info(_ referent: String) -> IndyCredentialInfo {
        return IndyCredentialInfo(
            referent: referent,
            attributes: ["name": "Ada"],
            schemaId: "JLNRNkS44QeUoJnwt4gKQh:2:badge:1.0",
            credentialDefinitionId: credDef,
            revocationRegistryId: nil,
            credentialRevocationId: nil)
    }

    private func retrieved() -> RetrievedCredentials {
        var retrieved = RetrievedCredentials()
        retrieved.requestedAttributes["employee"] = [
            RequestedAttribute(credentialId: "cred-1", timestamp: nil, revealed: true, credentialInfo: info("cred-1"), revoked: nil),
            RequestedAttribute(credentialId: "cred-revoked", timestamp: nil, revealed: true, credentialInfo: info("cred-revoked"), revoked: true)
        ]
        retrieved.requestedPredicates["expires"] = [
            AriesFramework.RequestedPredicate(credentialId: "cred-1", timestamp: nil, credentialInfo: info("cred-1"), revoked: nil)
        ]
        return retrieved
    }

    func testExpiresOnIsReadAsTheLastSecondOfThatUtcDayAndIgnoredWhenNotADate() {
        XCTAssertEqual(Mappers.expiresAt(["expiresOn": " 20300101 "])?.timeIntervalSince1970, 1_893_542_399)
        XCTAssertEqual(Mappers.expiresAt(["expiresOn": "20991231"])?.timeIntervalSince1970, 4_102_444_799)
        // Leap day.
        XCTAssertEqual(Mappers.expiresAt(["expiresOn": "20280229"])?.timeIntervalSince1970, 1_835_481_599)
        for bad in ["2030-01-01", "20270229", "20301301", "20300100", "00010101", "1893456000", "abcdefgh", "+2030101", ""] {
            XCTAssertNil(Mappers.expiresAt(["expiresOn": bad]), bad)
        }
        XCTAssertNil(Mappers.expiresAt(["expiresAt": "20300101"]))
        XCTAssertNil(Mappers.expiresAt([:]))
    }

    func testACredentialExpiresAfterItsLastSecond() {
        let credential = Credential(
            id: "c", schemaName: "s", schemaVersion: "1.0", credentialDefinitionId: credDef, attributes: [:],
            expiresAt: Date(timeIntervalSince1970: 100))
        XCTAssertFalse(credential.isExpired(at: Date(timeIntervalSince1970: 100)))
        XCTAssertTrue(credential.isExpired(at: Date(timeIntervalSince1970: 101)))
    }

    func testCredentialValuesAreTheRawValues() throws {
        let json = #"{"schema_id":"s","values":{"name":{"raw":"Ada","encoded":"123"},"expiresOn":{"raw":"20300101","encoded":"20300101"}}}"#
        XCTAssertEqual(try Mappers.credentialValues(json), ["name": "Ada", "expiresOn": "20300101"])
    }

    func testTheCredentialDefinitionIdComesFromTheOfferAttachment() {
        XCTAssertEqual(Mappers.credentialDefinitionId(fromOffer: #"{"schema_id":"s","cred_def_id":"\#(credDef)","nonce":"1"}"#), credDef)
        XCTAssertNil(Mappers.credentialDefinitionId(fromOffer: "not json"))
    }

    func testProofRequestGroupsAndPredicatesAreExposedWithoutIndyTypes() throws {
        let request = try JSONDecoder().decode(AriesFramework.ProofRequest.self, from: Data("""
            {"name":"smoke-platform-ios","version":"1.0","nonce":"42",
             "requested_attributes":{"employee":{"names":["name","department"],"restrictions":[{"cred_def_id":"\(credDef)"}]},
              "city":{"name":"city"}},
             "requested_predicates":{"expires":{"name":"expiresOn","p_type":">=","p_value":20270101,"restrictions":[{"cred_def_id":"\(credDef)"}]}}}
            """.utf8))
        let receivedAt = Date(timeIntervalSince1970: 1)

        let mapped = Mappers.proofRequest(id: "proof-1", connectionId: "conn-1", connectionLabel: "Acme", receivedAt: receivedAt, request: request)

        XCTAssertEqual(mapped.name, "smoke-platform-ios")
        XCTAssertEqual(mapped.attributeGroups, [
            RequestedAttributeGroup(key: "city", attributeNames: ["city"]),
            RequestedAttributeGroup(key: "employee", attributeNames: ["name", "department"])
        ])
        XCTAssertEqual(mapped.predicates, [
            OneTwoIdSDK.RequestedPredicate(key: "expires", attributeName: "expiresOn", comparison: ">=", value: 20_270_101)
        ])
    }

    func testRevokedCandidatesAreNotOffered() {
        let options = Mappers.proofRequestOptions("proof-1", retrieved())
        XCTAssertEqual(options.attributeGroups["employee"]?.map { $0.credentialId }, ["cred-1"])
        XCTAssertTrue(options.isSatisfiable)
        XCTAssertEqual(options.defaultSelection(), ProofSelection(attributeGroups: ["employee": "cred-1"], predicates: ["expires": "cred-1"]))
    }

    func testARequestWithAnUnanswerableGroupIsNotSatisfiable() {
        var retrieved = RetrievedCredentials()
        retrieved.requestedAttributes["employee"] = []
        let options = Mappers.proofRequestOptions("proof-1", retrieved)
        XCTAssertFalse(options.isSatisfiable)
        XCTAssertNil(options.defaultSelection())
    }

    func testAValidSelectionBecomesRevealedRequestedCredentials() throws {
        let selection = ProofSelection(attributeGroups: ["employee": "cred-1"], predicates: ["expires": "cred-1"])
        let requested = try Mappers.requestedCredentials(retrieved(), selection)
        XCTAssertEqual(requested.requestedAttributes["employee"]?.credentialId, "cred-1")
        XCTAssertEqual(requested.requestedAttributes["employee"]?.revealed, true)
        XCTAssertEqual(requested.requestedPredicates["expires"]?.credentialId, "cred-1")
    }

    func testSelectionsThatDoNotCoverTheRequestAreRefused() async {
        let predicates = ["expires": "cred-1"]
        let cases = [
            ProofSelection(attributeGroups: [:], predicates: predicates),
            ProofSelection(attributeGroups: ["employee": "cred-1"], predicates: [:]),
            ProofSelection(attributeGroups: ["employee": "cred-unknown"], predicates: predicates),
            ProofSelection(attributeGroups: ["employee": "cred-revoked"], predicates: predicates),
            ProofSelection(attributeGroups: ["employee": "cred-1", "other": "cred-1"], predicates: predicates)
        ]
        for selection in cases {
            await assertThrows("invalidSelection for \(selection)", { try Mappers.requestedCredentials(retrieved(), selection) }) {
                if case .invalidSelection = $0 { return true }
                return false
            }
        }
    }
}
