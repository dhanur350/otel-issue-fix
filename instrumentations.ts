// instrumentation.ts
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { AwsLambdaInstrumentation } from '@opentelemetry/instrumentation-aws-lambda';
import { diag, DiagConsoleLogger, DiagLogLevel, metrics, trace } from '@opentelemetry/api';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { registerInstrumentations } from '@opentelemetry/instrumentation';

// Increase logging for debugging (change to ERROR in prod)
diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.INFO);

// Exporter endpoint for New Relic (US)
const NEW_RELIC_OTLP_URL = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'https://otlp.nr-data.net:4318/v1/traces';
const NEW_RELIC_LICENSE_KEY = process.env.NEW_RELIC_LICENSE_KEY || '';

// Trace exporter (OTLP over HTTP) to New Relic
const traceExporter = new OTLPTraceExporter({
  url: NEW_RELIC_OTLP_URL,
  headers: {
    // New Relic expects 'api-key' header for OTLP ingestion.
    // Put your New Relic license key or Insert API key in NEW_RELIC_LICENSE_KEY env var.
    'api-key': NEW_RELIC_LICENSE_KEY,
  },
});

// Metric exporter (OTLP)
const metricExporter = new OTLPMetricExporter({
  url: process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || 'https://otlp.nr-data.net:4318/v1/metrics',
  headers: {
    'api-key': NEW_RELIC_LICENSE_KEY,
  },
});

// Resource describing this service
const resource = new Resource({
  [SemanticResourceAttributes.SERVICE_NAME]: process.env.SERVICE_NAME || 'lambda-send-digital-letter',
  [SemanticResourceAttributes.SERVICE_VERSION]: process.env.SERVICE_VERSION || '1.0.0',
});

// Create a MeterProvider and attach an exporter with periodic reader
const meterProvider = new MeterProvider({
  resource,
});
const metricReader = new PeriodicExportingMetricReader({
  exporter: metricExporter,
  exportIntervalMillis: 10_000, // export every 10s
});
meterProvider.addMetricReader(metricReader);

// Initialize NodeSDK with instrumentations
const sdk = new NodeSDK({
  resource,
  traceExporter,
  instrumentations: [
    new HttpInstrumentation({
      // record request/response bodies? default is false. Keep minimal.
      requestHook: (span, request) => {
        // Optionally add HTTP attributes
      },
      responseHook: (span, response) => {
        // Optionally add response attributes
      },
    }),
    new AwsLambdaInstrumentation({
      // If using AWS SDK or other lambda-specific hooks, default config is fine.
    }),
  ],
  metricReader: metricReader, // metrics via OTLP
});

// Cold start detection metric: make a meter & instruments here
const meter = meterProvider.getMeter('lambda-metrics');
export const coldStartCounter = meter.createCounter('lambda_cold_start', {
  description: 'Counts number of cold starts (1 for cold, 0 for warm)',
});
export const requestDurationHistogram = meter.createHistogram('http_client_duration_ms', {
  description: 'Histogram of HTTP client durations in ms',
});
export const errorCounter = meter.createCounter('http_client_errors', {
  description: 'Counts of errors when calling target API',
});

// Start SDK (async)
let sdkStarted = false;
export async function startInstrumentation() {
  if (sdkStarted) return;
  try {
    await sdk.start();
    sdkStarted = true;
    diag.info('OpenTelemetry SDK started');
  } catch (err) {
    diag.error('Failed to start OpenTelemetry SDK', err as Error);
  }
}

// Graceful shutdown helper
export async function shutdownInstrumentation() {
  try {
    await sdk.shutdown();
    diag.info('OpenTelemetry SDK shut down');
  } catch (err) {
    diag.error('Error shutting down OpenTelemetry SDK', err as Error);
  }
}
