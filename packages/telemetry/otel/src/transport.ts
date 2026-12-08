/** Explicit OTLP JSON transport for feedback-authorized Session logs. */
import { createOtlpHttpExportDelegate, createOtlpHttpExporterMetrics, getSharedConfigurationFromEnvironment, httpAgentFactoryFromOptions } from '@opentelemetry/otlp-exporter-base/node-http'
import { type ExporterMetrics, getSharedConfigurationDefaults, mergeOtlpSharedConfigurationWithDefaults, OTLPExporterBase } from '@opentelemetry/otlp-exporter-base'
import { JsonLogsSerializer, LogsExporterMetricsHelper } from '@opentelemetry/otlp-transformer'
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs'

/** `otel.component.type` reported by OTLP HTTP log exporter self-observability metrics. */
const OTLP_HTTP_LOG_EXPORTER_COMPONENT_TYPE = 'otlp_http_log_exporter'

/** Agent factory for the request protocol, as the exporter's delegate expects. */
type AgentFactory = (protocol: string) => ReturnType<ReturnType<typeof httpAgentFactoryFromOptions>>

/**
 * Collector and SDK HTTP settings accepted by this package's log exporters.
 *
 * Stated here rather than taken from the exporter's legacy configuration type, which
 * the SDK marks deprecated. No meter provider crosses this seam: the metrics recorder
 * stays noop.
 */
export interface LogExporterOptions {
  /** Full HTTP(S) logs destination. */
  url: string
  /** Collector-local headers, as a map or an async factory. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>)
  /** Per-request timeout in milliseconds. */
  timeoutMillis?: number
  /** Maximum number of in-flight export requests. */
  concurrencyLimit?: number
  /** Request body compression; defaults to none. */
  compression?: 'gzip' | 'none'
  /** Keep-alive for the agent this package creates; a supplied agent decides for itself. */
  keepAlive?: boolean
  /** Agent options, or a factory returning an agent for the request protocol. */
  httpAgentOptions?: Parameters<typeof httpAgentFactoryFromOptions>[0] | AgentFactory
  /** User-agent prefix for outgoing requests. */
  userAgent?: string
}

/**
 * Create an SDK JSON exporter without inheriting another collector's headers or TLS identity.
 * @param options - explicit endpoint, headers, agent, and SDK transport settings.
 * @returns the exporter owned by one independent log pipeline.
 */
export function createLogExporter(options: LogExporterOptions): LogRecordExporter {
  return new OTLPExporterBase(createOtlpHttpExportDelegate(
    logTransportOptions(options), JsonLogsSerializer, OTLP_HTTP_LOG_EXPORTER_COMPONENT_TYPE, LogsExporterMetricsHelper, undefined))
}

/**
 * Create one log exporter's self-observability metrics; without a meter provider they record nothing.
 * @param url - collector endpoint recorded as the metrics server address and port.
 * @returns the metrics recorder required by an OTLP HTTP log export delegate.
 */
export function createLogExporterMetrics(url: string): ExporterMetrics<ReadableLogRecord[]> {
  return createOtlpHttpExporterMetrics(OTLP_HTTP_LOG_EXPORTER_COMPONENT_TYPE, LogsExporterMetricsHelper, url, undefined)
}

/**
 * Resolve collector-local headers and agents with shared SDK timeout and compression defaults.
 * @param options - explicit endpoint and SDK HTTP settings.
 * @returns resolved transport settings without ambient credentials.
 */
export function logTransportOptions(
  options: LogExporterOptions,
): Parameters<typeof createOtlpHttpExportDelegate>[0] {
  const shared = mergeOtlpSharedConfigurationWithDefaults({
    ...options.timeoutMillis === undefined ? {} : { timeoutMillis: options.timeoutMillis },
    ...options.concurrencyLimit === undefined ? {} : { concurrencyLimit: options.concurrencyLimit },
    ...options.compression === undefined ? {} : { compression: options.compression },
  }, getSharedConfigurationFromEnvironment('LOGS'), getSharedConfigurationDefaults())
  return {
    ...shared,
    url: options.url,
    headers: async () => ({
      'Content-Type': 'application/json',
      ...typeof options.headers === 'function' ? await options.headers() : options.headers,
    }),
    // An agent factory owns the returned agent, including its keepAlive setting.
    // The SDK factory now folds the ambient proxy environment into every agent it
    // builds. Telemetry export stays direct: the collector connection carries only
    // the explicit deployment settings.
    agentFactory: typeof options.httpAgentOptions === 'function'
      ? options.httpAgentOptions
      : async (protocol: string) => {
        const { Agent } = await (protocol === 'http:' ? import('node:http') : import('node:https'))
        const agentOptions = options.httpAgentOptions
        return new Agent({ keepAlive: options.keepAlive ?? true, ...typeof agentOptions === 'object' ? agentOptions : {} })
      },
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
  }
}
