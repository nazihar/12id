import Foundation
import XCTest
@testable import OneTwoIdSDK

/// Virtual time: sleepers wake in order of their deadline, and only when a test moves the time.
final class TestClock: DeliveryClock, @unchecked Sendable {
    private struct Sleeper {
        let id: UUID
        let deadline: TimeInterval
        let continuation: CheckedContinuation<Void, Error>
    }

    private struct State {
        var now: TimeInterval = 0
        var sleepers = [Sleeper]()
        var cancelled = Set<UUID>()
        /// Counts what happens, to tell when nothing happens any more.
        var activity = 0
    }

    private let state = Locked(State())

    var now: TimeInterval { state.withValue { $0.now } }

    func touch() {
        state.withValue { $0.activity += 1 }
    }

    func sleep(_ seconds: TimeInterval) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let isCancelled: Bool = state.withValue { state in
                    state.activity += 1
                    if state.cancelled.contains(id) {
                        return true
                    }
                    state.sleepers.append(Sleeper(id: id, deadline: state.now + max(seconds, 0), continuation: continuation))
                    return false
                }
                if isCancelled {
                    continuation.resume(throwing: CancellationError())
                }
            }
        } onCancel: {
            let sleeper: Sleeper? = state.withValue { state in
                state.activity += 1
                state.cancelled.insert(id)
                guard let index = state.sleepers.firstIndex(where: { $0.id == id }) else {
                    return nil
                }
                return state.sleepers.remove(at: index)
            }
            sleeper?.continuation.resume(throwing: CancellationError())
        }
    }

    func advance(by seconds: TimeInterval) async {
        let target = now + seconds
        while true {
            await settle()
            let next: Sleeper? = state.withValue { state in
                // The first of equal deadlines: the one that went to sleep first.
                guard let earliest = state.sleepers.map({ $0.deadline }).min(), earliest <= target,
                      let index = state.sleepers.firstIndex(where: { $0.deadline == earliest }) else {
                    return nil
                }
                state.now = max(state.now, earliest)
                return state.sleepers.remove(at: index)
            }
            guard let next = next else {
                break
            }
            next.continuation.resume()
        }
        state.withValue { $0.now = target }
    }

    /// Lets every task run until it sleeps or ends.
    func settle() async {
        var quiet = 0
        var last = -1
        while quiet < 4 {
            try? await Task.sleep(nanoseconds: 500_000)
            let activity = state.withValue { $0.activity }
            quiet = activity == last ? quiet + 1 : 0
            last = activity
        }
    }
}

func assertThrows<T>(
    _ expected: String,
    _ body: () async throws -> T,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ matches: (OneTwoIdError) -> Bool) async {

    do {
        _ = try await body()
        XCTFail("expected \(expected)", file: file, line: line)
    } catch let error as OneTwoIdError {
        XCTAssertTrue(matches(error), "expected \(expected), got \(error)", file: file, line: line)
    } catch {
        XCTFail("expected \(expected), got \(error)", file: file, line: line)
    }
}
