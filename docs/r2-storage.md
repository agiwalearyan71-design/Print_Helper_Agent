# Cloudflare R2 direct-upload foundation

This feature adds a private S3-compatible adapter and policy, not a live upload endpoint. No bucket, API token, paid subscription, migration, or production setting is created. Cloudflare R2 Standard free allowance is 10 GB-month, one million Class A and ten million Class B operations per month, with free internet egress; overages can incur charges. Checkout and actual cloud testing require explicit approval.

## Contract and integration gates

- Proposed 100 MiB per individual PDF/JPEG/PNG, 250 MiB per order, at most 20 files. Object keys are generated from order IDs and random UUIDs, not customer filenames.
- The API must atomically reserve stored plus outstanding bytes against the conservative 8 GB ceiling, warning at 5 GB. A 10 GB-month billing allowance is not a hard storage cap. Count storage, requests and abandoned reservations, and prevent abuse via per-shop/IP rate limits and customer order capabilities before exposing any signer.
- The browser will upload a File directly with a five-minute signed PUT, Content-Type and If-None-Match: \*; Content-Length is signed and supplied by the browser (not manually set in JS). Test this against actual R2 and mobile browsers before enabling. Conditional creation prevents overwriting an existing object; do not delete while any PUT grant is live.
- CORS: allow only approved frontend origins; PUT and the signed Content-Type/If-None-Match headers. Keep the bucket private with public access disabled. Use a bucket-scoped credential only on the backend. Never store secrets or signed URLs in logs or Vite variables.
- Verify stored length, type and ETag with HEAD; declared type is not proof of document content. Add trusted content validation/scanning, page counts, frozen order settings and payment/agent authorization before queuing. Downloads use two-minute signed GETs issued only to the authenticated agent for its leased job.
- Schedule deletion five minutes after confirmed successful printing and after all upload URLs have expired; abandoned upload retention 24 hours. Persistent cleanup with retries and a longer lifecycle fallback is still required. Preserve order metadata without original file bytes. Pending/failed jobs need an explicit retention policy.
- The existing customer screen is still local-only PDF preparation with its prior 10 MiB preview limit. Large mobile browser parsing should be benchmarked separately; do not present 100 MiB as live until the upload endpoint exists and has passed end-to-end testing.

Local tests sign reservations for 1, 4, 10, 50 and 100 MiB without uploading bytes, check quotas and invalid metadata, and mock HEAD and DELETE. They do not prove network transfers, CORS, print completion or actual deletion.

Official references: https://developers.cloudflare.com/r2/pricing/, https://developers.cloudflare.com/r2/api/s3/presigned-urls/, https://developers.cloudflare.com/r2/api/s3/conditional-operations/, https://developers.cloudflare.com/r2/buckets/cors/.
