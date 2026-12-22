
import XCTest
@testable import AriesFramework

class InvitationUrlParserTest: XCTestCase {
    let oobUrl = "http://example.com/ssi?oob=eyJAdHlwZSI6Imh0dHBzOi8vZGlkY29tbS5vcmcvb3V0LW9mLWJhbmQvMS4xL2ludml0YXRpb24iLCJAaWQiOiI2OTIxMmEzYS1kMDY4LTRmOWQtYTJkZC00NzQxYmNhODlhZjMiLCJsYWJlbCI6IkZhYmVyIENvbGxlZ2UiLCJnb2FsX2NvZGUiOiJpc3N1ZS12YyIsImdvYWwiOiJUbyBpc3N1ZSBhIEZhYmVyIENvbGxlZ2UgR3JhZHVhdGUgY3JlZGVudGlhbCIsImhhbmRzaGFrZV9wcm90b2NvbHMiOlsiaHR0cHM6Ly9kaWRjb21tLm9yZy9kaWRleGNoYW5nZS8xLjAiLCJodHRwczovL2RpZGNvbW0ub3JnL2Nvbm5lY3Rpb25zLzEuMCJdLCJzZXJ2aWNlcyI6WyJkaWQ6c292OkxqZ3BTVDJyanNveFllZ1FEUm03RUwiXX0K"
    let invitationUrl = "https://example.com?c_i=eyJAdHlwZSI6ICJkaWQ6c292OkJ6Q2JzTlloTXJqSGlxWkRUVUFTSGc7c3BlYy9jb25uZWN0aW9ucy8xLjAvaW52aXRhdGlvbiIsICJAaWQiOiAiZmM3ODFlMDItMjA1YS00NGUzLWE5ZTQtYjU1Y2U0OTE5YmVmIiwgInNlcnZpY2VFbmRwb2ludCI6ICJodHRwczovL2RpZGNvbW0uZmFiZXIuYWdlbnQuYW5pbW8uaWQiLCAibGFiZWwiOiAiQW5pbW8gRmFiZXIgQWdlbnQiLCAicmVjaXBpZW50S2V5cyI6IFsiR0hGczFQdFRabjdmYU5LRGVnMUFzU3B6QVAyQmpVckVjZlR2bjc3SnBRTUQiXX0="

    func testPlainUrl() async throws {
        var (outOfBandInvitation, invitation) = try await InvitationUrlParser.parseUrl(oobUrl)
        XCTAssertNotNil(outOfBandInvitation)
        XCTAssertNil(invitation)
        XCTAssertEqual(outOfBandInvitation?.label, "Faber College")

        (outOfBandInvitation, invitation) = try await InvitationUrlParser.parseUrl(invitationUrl)
        XCTAssertNil(outOfBandInvitation)
        XCTAssertNotNil(invitation)
    }

    private func json(_ message: some Encodable) throws -> StubHttp.Answer {
        return StubHttp.Answer(headers: ["Content-Type": "application/json"], body: try JSONEncoder().encode(message))
    }

    func testShortUrl() async throws {
        let oob = try OutOfBandInvitation.fromUrl(oobUrl)
        var (outOfBandInvitation, invitation) = try await InvitationUrlParser.invitationFromShortUrl(
            "https://example.com/oob", client: StubHttp.client([try json(oob)]))
        XCTAssertNil(invitation)
        XCTAssertEqual(outOfBandInvitation?.label, "Faber College")

        let connection = try ConnectionInvitationMessage.fromUrl(invitationUrl)
        (outOfBandInvitation, invitation) = try await InvitationUrlParser.invitationFromShortUrl(
            "https://example.com/invitation", client: StubHttp.client([try json(connection)]))
        XCTAssertNil(outOfBandInvitation)
        XCTAssertNotNil(invitation)
    }

    func testShortUrlThatIsNotFound() async throws {
        do {
            _ = try await InvitationUrlParser.invitationFromShortUrl(
                "https://example.com/invalid", client: StubHttp.client([StubHttp.Answer(status: 404)]))
            XCTFail("Should throw error")
        } catch let error as HttpStatusError {
            XCTAssertEqual(error.statusCode, 404)
        }
    }
}
