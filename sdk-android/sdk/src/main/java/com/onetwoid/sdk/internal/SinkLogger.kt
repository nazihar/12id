package com.onetwoid.sdk.internal

import com.onetwoid.sdk.LogLevel
import org.slf4j.ILoggerFactory
import org.slf4j.Logger
import org.slf4j.helpers.MarkerIgnoringBase
import org.slf4j.helpers.MessageFormatter
import java.util.concurrent.ConcurrentHashMap

/**
 * Hands the framework's log lines to the SDK's [com.onetwoid.sdk.LogSink]. Without it the framework is silent,
 * and every stall across the mediator becomes guesswork (4-init trap 16). [SdkLog] gives it to the framework
 * directly. It is not an slf4j binding: slf4j 2, which the AWS add-on brings, ignores a 1.7 binding, and a
 * binding would also take the lines of the app's other libraries.
 *
 * Lines below `OneTwoIdConfig.minLogLevel` are dropped here and in [SdkLog] (review M14): the
 * framework's debug lines carry proof-request contents and connection records.
 */
internal class SinkLoggerFactory : ILoggerFactory {
    private val loggers = ConcurrentHashMap<String, Logger>()

    override fun getLogger(name: String): Logger = loggers.getOrPut(name) { SinkLogger(name) }
}

internal class SinkLogger(private val loggerName: String) : MarkerIgnoringBase() {
    private val tag = loggerName.substringAfterLast('.')

    private fun emit(level: LogLevel, message: String?, error: Throwable?) {
        SdkLog.log(level, "[$tag] ${message.orEmpty()}", error)
    }

    private fun emit(level: LogLevel, format: String?, vararg args: Any?) {
        val tuple = MessageFormatter.arrayFormat(format, args)
        emit(level, tuple.message, tuple.throwable)
    }

    override fun getName(): String = loggerName

    override fun isTraceEnabled(): Boolean = false
    override fun trace(msg: String?) = Unit
    override fun trace(format: String?, arg: Any?) = Unit
    override fun trace(format: String?, arg1: Any?, arg2: Any?) = Unit
    override fun trace(format: String?, vararg arguments: Any?) = Unit
    override fun trace(msg: String?, t: Throwable?) = Unit

    override fun isDebugEnabled(): Boolean = SdkLog.enabled(LogLevel.Debug)
    override fun debug(msg: String?) = emit(LogLevel.Debug, msg, null)
    override fun debug(format: String?, arg: Any?) = emit(LogLevel.Debug, format, arg)
    override fun debug(format: String?, arg1: Any?, arg2: Any?) = emit(LogLevel.Debug, format, arg1, arg2)
    override fun debug(format: String?, vararg arguments: Any?) = emit(LogLevel.Debug, format, *arguments)
    override fun debug(msg: String?, t: Throwable?) = emit(LogLevel.Debug, msg, t)

    override fun isInfoEnabled(): Boolean = SdkLog.enabled(LogLevel.Info)
    override fun info(msg: String?) = emit(LogLevel.Info, msg, null)
    override fun info(format: String?, arg: Any?) = emit(LogLevel.Info, format, arg)
    override fun info(format: String?, arg1: Any?, arg2: Any?) = emit(LogLevel.Info, format, arg1, arg2)
    override fun info(format: String?, vararg arguments: Any?) = emit(LogLevel.Info, format, *arguments)
    override fun info(msg: String?, t: Throwable?) = emit(LogLevel.Info, msg, t)

    override fun isWarnEnabled(): Boolean = SdkLog.enabled(LogLevel.Warn)
    override fun warn(msg: String?) = emit(LogLevel.Warn, msg, null)
    override fun warn(format: String?, arg: Any?) = emit(LogLevel.Warn, format, arg)
    override fun warn(format: String?, vararg arguments: Any?) = emit(LogLevel.Warn, format, *arguments)
    override fun warn(format: String?, arg1: Any?, arg2: Any?) = emit(LogLevel.Warn, format, arg1, arg2)
    override fun warn(msg: String?, t: Throwable?) = emit(LogLevel.Warn, msg, t)

    override fun isErrorEnabled(): Boolean = SdkLog.enabled(LogLevel.Error)
    override fun error(msg: String?) = emit(LogLevel.Error, msg, null)
    override fun error(format: String?, arg: Any?) = emit(LogLevel.Error, format, arg)
    override fun error(format: String?, arg1: Any?, arg2: Any?) = emit(LogLevel.Error, format, arg1, arg2)
    override fun error(format: String?, vararg arguments: Any?) = emit(LogLevel.Error, format, *arguments)
    override fun error(msg: String?, t: Throwable?) = emit(LogLevel.Error, msg, t)
}
