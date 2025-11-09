// handler.ts
import 'source-map-support/register';
import { Context, Handler } from 'aws-lambda';
import fetch from 'node-fetch';
import { trace, context as otContext, propagation } from '@opentelemetry/api';
import { startInstrumentation, coldStartCounter, requestDurationHistogram, errorCounter } from './instrumentation';

// Track cold start once (set true after first invocation)
let coldStart = true;

/**
 * Utility: milliseconds from hrtime tuple
 */
function hrtimeToMs(hr: [number, number]) {
  return hr[0] * 1000 + hr[1] / 1_000_000;
}

// Start instrumentation on module load (ensures the SDK is started before Lambda handler runs)
startInstrumentation()
  .catch((e) => console.error('Instrumentation start failed', e));

/**
 * Lambda handler
 * Expects event.body to contain:
 * {
 *   caseNumber: string,
 *   documentReferenceId: string,
 *   payload: { ... } // body you'd like to send
 * }
 *
 * Environment variables required:
 * - TARGET_API_BASE_URL (e.g. https://api.example.com)
 * - TARGET_API_KEY (if your API needs an API key)
 *
 * New Relic envs:
 * - NEW_RELIC_LICENSE_KEY
 */
export const handler: Handler = async (event: any, context: Context) => {
  const tracer = trace.getTracer('lambda-send-digital-letter');
  const meterLabels = {
    service: process.env.SERVICE_NAME || 'lambda-send-digital-letter',
  };

  // Cold start detection: increment a metric once per cold start
  if (coldStart) {
    try {
      coldStartCounter.add(1, meterLabels);
    } catch (e) {
      console.warn('coldStart metric error', e);
    }
    coldStart = false;
  }

  // Guard: parse input
  const body = event?.body ? (typeof event.body === 'string' ? JSON.parse(event.body) : event.body) : {};

  const caseNumber = body.caseNumber || event.caseNumber || process.env.DEFAULT_CASE_NUMBER;
  const documentReferenceId = body.documentReferenceId || event.documentReferenceId || process.env.DEFAULT_DOCUMENT_REFERENCE_ID;
  const payload = body.payload || {};

  if (!caseNumber || !documentReferenceId) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: 'caseNumber and documentReferenceId are required' }),
    };
  }

  // Build URL
  const baseUrl = process.env.TARGET_API_BASE_URL;
  if (!baseUrl) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'TARGET_API_BASE_URL not configured in environment' }),
    };
  }
  const url = `${baseUrl.replace(/\/$/, '')}/private/3519357/cases/${encodeURIComponent(caseNumber)}/documents/${encodeURIComponent(documentReferenceId)}/send-digital-letter`;

  // Create a span for this outbound HTTP request
  return await tracer.startActiveSpan('send-digital-letter', async (span) => {
    const start = process.hrtime();
    try {
      span.setAttribute('http.method', 'POST');
      span.setAttribute('http.url', url);
      span.setAttribute('lambda.request_id', context.awsRequestId);

      // Inject context headers so downstream services can correlate traces
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };

      // If you have a target API key header name, set it here with env var TARGET_API_KEY
      if (process.env.TARGET_API_KEY) {
        headers['authorization'] = `Bearer ${process.env.TARGET_API_KEY}`;
      }

      // Propagate trace headers (W3C traceparent)
      propagation.inject(otContext.active(), headers);

      // Perform HTTP call (node-fetch)
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        // important to set a timeout (you can implement AbortController if desired)
      });

      const durationMs = hrtimeToMs(process.hrtime(start));
      // record duration in ms
      requestDurationHistogram.record(durationMs, meterLabels);

      span.setAttribute('http.status_code', res.status);
      span.setAttribute('http.response_content_length', res.headers.get('content-length') || '');

      const text = await res.text();
      let parsed;
      try {
        parsed = text ? JSON.parse(text) : text;
      } catch (e) {
        parsed = text;
      }

      if (!res.ok) {
        // Count as error
        errorCounter.add(1, { ...meterLabels, http_status: String(res.status) });
        span.setStatus({ code: 2, message: `HTTP ${res.status}` });
        span.recordException({ name: 'HTTPError', message: `Status ${res.status}`, stack: text });
        return {
          statusCode: res.status,
          body: JSON.stringify({
            error: 'Upstream API error',
            upstreamStatus: res.status,
            body: parsed,
          }),
        };
      }

      // success
      span.setStatus({ code: 1 });
      return {
        statusCode: 200,
        body: JSON.stringify({
          message: 'Sent digital letter successfully',
          upstreamResponse: parsed,
          durationMs,
        }),
      };
    } catch (err: any) {
      const durationMs = hrtimeToMs(process.hrtime(start));
      requestDurationHistogram.record(durationMs, meterLabels);

      errorCounter.add(1, { ...meterLabels, error: err?.name || 'Unknown' });

      span.recordException(err);
      span.setStatus({ code: 2, message: err?.message || 'Unhandled error' });

      console.error('Error calling send-digital-letter', err);

      return {
        statusCode: 500,
        body: JSON.stringify({ error: 'Internal server error', details: err?.message }),
      };
    } finally {
      span.end();
      // Do NOT shutdown OTEL SDK here (Lambda may reuse runtime) — let Node process exit.
    }
  });
};
