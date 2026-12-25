# Scoped local MCP

Disabled by default. Use an isolated Log home for testing. Set LOG_MCP_PORT to an unused port above 1023 and include scoped-mcp if LOG_PLUGINS is a named allowlist. Restart Log. Only POST to http://127.0.0.1:PORT/mcp is served (other methods return 405 with Allow: POST; unauthorized calls return 401 with WWW-Authenticate: Bearer). Keep this endpoint local. Never proxy Log's UI or ACP port.

Create mcp-grants.json in the Log home with mode 0600. Store an array of objects with app (unique lowercase letters, digits, hyphens or underscores), sha256 (lowercase hex digest of a separate random 32-byte token encoded as hex, hashing the encoded string), threads (up to 200 explicit conversation IDs) and optional archived (default false). Send the encoded token as a Bearer credential. Rotate by replacing the digest. Remove the grant to revoke. Changes apply on each call and reads recheck before returning. No automatic descendant grants. A grant covers the conversation's visible fork history. Only grant access to clients trusted with all visible message text, which can include sensitive content. There is no automatic secret redaction.

Use thread_tree to find granted IDs, atlas for local counts, job_status for recent worker state and artifact_versions for revision metadata. Set archived on supported tools to include unlisted conversations if granted. Use history_search with query and optionally role (user, assistant, or third_person), then pass before back until absent. entry_read returns up to 8000 characters. Third-person entries (source log.third, including thread mail and attributed MCP follow-ups) carry role third_person, thirdPerson: true, and optional by provenance; they are never reported as role user. Entry roles describe storage provenance and do not authenticate a human author.

## Optional follow-ups

Leave LOG_MCP_FOLLOW_UP unset for read-only use. A host operator may explicitly enable normal model turns (which can incur costs) with LOG_MCP_FOLLOW_UP=1 and an additional send array of conversation IDs on the app grant. Both threads and send must include the target, which must be currently listed. App IDs must be unique and stable across token rotations. Never reuse an app ID for another principal.

message_submit takes thread, nonce (1–64 letters, digits, hyphens or underscores), kind (send, request or reply), text and, only for replies, replyTo (entry ID). Retry lost acknowledgements with identical arguments. message_status takes thread and nonce. The returned submissionId is native to Log. The delivery field reflects Pi Durable input state. Review and work completion remain unknown. Messages are third-person follow-ups and subject to normal host policy. No additional permissions are conferred.

## Local event polling

LOG_MCP_EVENTS=1 enables SDK Events polling for modern clients declaring the io.modelcontextprotocol/events extension. Use events/list and events/poll with a granted, listed thread. message.created covers visible user, third-person (log.third) and textual assistant entries matching entry_read and history_search. artifact.version_created reports version changes. Payloads contain IDs, commit sequence and version only, with stored ISO timestamps for maxAgeMs filtering when available. A message uses its entry ID and version zero. An artifact uses its document ID.

Omit the cursor to start now. Persist the returned cursor per thread and event name. Deduplicate by eventId, drain hasMore and refresh from the read tools on truncated. Polling uses stored commits, with no outgoing network calls, push stream or webhook registration.
