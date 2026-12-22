import Foundation
internal import AriesFramework

/// The one place SDK and framework log lines go; `initialize` installs the host app's sink.
enum SdkLog {
    private struct Target {
        var sink: LogSink?
        var minLevel = LogLevel.info
    }

    private static let target = Locked(Target())

    static func install(_ sink: LogSink?, minLevel: LogLevel) {
        target.withValue { $0 = Target(sink: sink, minLevel: minLevel) }
        guard sink != nil else {
            AgentLog.setSink(nil)
            return
        }
        AgentLog.setSink(minLevel: AgentLogLevel(minLevel)) { level, category, message in
            log(LogLevel(level), "[\(category)] \(message)")
        }
    }

    static func log(_ level: LogLevel, _ message: @autoclosure () -> String, _ error: Error? = nil) {
        let target = target.withValue { $0 }
        guard let sink = target.sink, level >= target.minLevel else {
            return
        }
        sink(level, message(), error)
    }

    static func debug(_ message: @autoclosure () -> String) { log(.debug, message()) }
    static func info(_ message: @autoclosure () -> String) { log(.info, message()) }
    static func warn(_ message: @autoclosure () -> String, _ error: Error? = nil) { log(.warn, message(), error) }
    static func error(_ message: @autoclosure () -> String, _ error: Error? = nil) { log(.error, message(), error) }
}

private extension AgentLogLevel {
    init(_ level: LogLevel) {
        switch level {
        case .debug: self = .debug
        case .info: self = .info
        case .warn: self = .warning
        case .error: self = .error
        }
    }
}

private extension LogLevel {
    init(_ level: AgentLogLevel) {
        switch level {
        case .debug: self = .debug
        case .info: self = .info
        case .warning: self = .warn
        case .error: self = .error
        }
    }
}
