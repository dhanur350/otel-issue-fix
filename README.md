Place instrumentation.ts and handler.ts under src/ (so src/instrumentation.ts and src/handler.ts).

Build & Deploy
ENV vars to set in the Lambda function (Configuration → Environment variables)

NEW_RELIC_LICENSE_KEY = <your-new-relic-license-or-insert-api-key>
(used as api-key header for OTLP ingestion)

OTEL_EXPORTER_OTLP_ENDPOINT = https://otlp.nr-data.net:4318/v1/traces (optional - default used)

OTEL_EXPORTER_OTLP_METRICS_ENDPOINT = https://otlp.nr-data.net:4318/v1/metrics (optional)

SERVICE_NAME = lambda-send-digital-letter (optional)

TARGET_API_BASE_URL = https://your-api-host.example.com (REQUIRED)

TARGET_API_KEY = <api-key-for-your-private-endpoint> (if needed)

SERVICE_VERSION (optional)

Any DEFAULT_CASE_NUMBER / DEFAULT_DOCUMENT_REFERENCE_ID if you want defaults

IAM Role

Lambda only needs network access to call your target endpoint. Provide:

Basic Lambda execution role (AWSLambdaBasicExecutionRole) — for CloudWatch logs.

If your target API is inside VPC, attach VPC config and NAT/ENI permissions and ensure Lambda has network access.

Build & Package (simple)

npm install

Build with esbuild or tsc:

Option A (esbuild single-file bundle):
npx esbuild src/handler.ts --bundle --platform=node --target=node20 --outfile=dist/handler.js
Copy node_modules as needed — bundling may require marking some modules external. If you bundle everything, include instrumentation.ts code in the same bundle or import it so that it's included.

Option B (tsc): npx tsc to create dist/ and upload whole folder with node_modules.

Zip the contents (dist/* + node_modules/*) and upload to Lambda console, or use AWS CLI:

zip -r function.zip dist node_modules
aws lambda update-function-code --function-name your-function-name --zip-file fileb://function.zip


Set handler to handler.handler (assuming dist/handler.js module exports handler).

How the telemetry maps to New Relic dashboard (what you'll see)

Traces / Spans:

Each Lambda invocation will produce a top-level span send-digital-letter with attributes:

http.method, http.url, http.status_code, lambda.request_id

The HTTP instrumentation also emits spans for the fetch call (downstream HTTP span).

Metrics (exported to OTLP metrics):

lambda_cold_start (counter): increments once for the first cold start (useful for cold start detection).

http_client_duration_ms (histogram): request durations in milliseconds (use this to create latency charts / percentiles).

http_client_errors (counter): counts failed upstream responses or exceptions.

Error counts: increments whenever the upstream returns non-2xx or when unhandled exceptions occur.

Verify in New Relic

After deployment & invocation, wait ~30–60 seconds for OTLP metrics to ingest.

In New Relic One → Metrics / Dashboards:

Search for the exported metric names: lambda_cold_start, http_client_duration_ms, http_client_errors.

Create charts:

Latency: histogram(http_client_duration_ms) or use percentiles (p50, p95).

Error Rate: chart sum(http_client_errors) over time.

Cold starts: sum(lambda_cold_start) over time.

Traces: go to Distributed Tracing and search traces from service name lambda-send-digital-letter. You should see traces and spans, and you can click to inspect attributes.