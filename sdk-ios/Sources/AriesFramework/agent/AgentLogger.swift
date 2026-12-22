import Foundation

/**
 12id fork change (I14): upstream wrote to Apple's log only. The framework's lines go to one sink, which the SDK connects
 to the host app's `logSink`; without a sink nothing is logged. Debug lines carry message contents and connection
 records, so a line is only built when the sink's minimum level asks for it.
*/
public enum AgentLogLevel: Int, Comparable {
    case debug, info, warning, error

    public static func < (lhs: AgentLogLevel, rhs: AgentLogLevel) -> Bool {
        return lhs.rawValue < rhs.rawValue
    }
}

public enum AgentLog {
    public typealias Sink = (_ level: AgentLogLevel, _ category: String, _ message: String) -> Void

    private static let lock = NSLock()
    private static var sink: Sink?
    private static var minLevel = AgentLogLevel.info

    public static func setSink(minLevel: AgentLogLevel = .info, _ sink: Sink?) {
        lock.lock()
        defer { lock.unlock() }
        self.minLevel = minLevel
        self.sink = sink
    }

    static func write(_ level: AgentLogLevel, _ category: String, _ message: () -> String) {
        lock.lock()
        let target = level >= minLevel ? sink : nil
        lock.unlock()
        target?(level, category, message())
    }
}

struct AgentLogger {
    let category: String

    func debug(_ message: @autoclosure () -> String) { AgentLog.write(.debug, category, message) }
    func info(_ message: @autoclosure () -> String) { AgentLog.write(.info, category, message) }
    func warning(_ message: @autoclosure () -> String) { AgentLog.write(.warning, category, message) }
    func error(_ message: @autoclosure () -> String) { AgentLog.write(.error, category, message) }
}
