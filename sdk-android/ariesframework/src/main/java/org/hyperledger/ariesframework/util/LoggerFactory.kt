package org.hyperledger.ariesframework.util

import org.slf4j.ILoggerFactory
import org.slf4j.Logger

/**
 * 12id fork change (F17): where the framework gets its loggers. The SDK sets [loggers], so the framework's lines
 * reach it whatever slf4j version or binding the app has. Without it slf4j chooses, as upstream does.
 */
object LoggerFactory {
    @Volatile var loggers: ILoggerFactory? = null

    fun getLogger(clazz: Class<*>): Logger = loggers?.getLogger(clazz.name) ?: org.slf4j.LoggerFactory.getLogger(clazz)
}
