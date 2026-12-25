# Queued asks by owner

The existing artifact tell target stays authoritative. Main is the front door for ambiguous work. Route to one accountable owner directly. Suggested ownership boundaries are Core for server and harness, UI for screens and artifacts, Operations for workers and recovery, and Knowledge for memory. Bind existing IDs after review. Keep active jobs, replies and aliases pinned to their original destinations. This policy changes delivery timing only. No thread is merged, moved or deleted.

## Trial

1. Leave threads.askMode off for legacy behavior. Set threads.askOwners to a comma-separated list of existing numeric thread IDs. Empty disables the trial. Syntax is checked, existence is checked on delivery.
2. Restart in shadow mode. The existing timer reports an aggregate count of age-eligible owner mailboxes without claiming them. Legacy handling continues. Shadow does not simulate quota or retry decisions.
3. Restart in canary mode with one approved owner. Observe queued ask age, admission count, mailbox size and paid spend. Other destinations retain the legacy ten-minute sweep and six-hour gate. Restore off and restart to roll back. No batch rewrite is required.

The selected owner's oldest explicit ask becomes eligible at 30 seconds. One minute ticks normally deliver in 30–90 seconds. One batch may carry several asks plus passive mail. No classifier or passive-only wake runs for that owner. Explicit urgent inputs, busy steers and natural beforeRequest drains remain independent. A previously stamped passive-only batch retains its sticky batch ID without delaying newly arriving unstamped asks; those asks claim a fresh batch ID and wake at 30 seconds, and the receiver's natural beforeRequest drain clears the passive batch on that wake. Monitor the existing five-minute blocked signal.

## Limits and recovery

SQLite reserves a batch and owner together. Up to four attempts per rolling minute and four concurrent sweep admissions, with a five-minute crash lease. A single running mailer also bounds outstanding submissions after lease expiry. Sixteen healthy targets fit in four ticks. More targets, slow submissions or failures can exceed the congestion threshold. The cap covers admission, not model execution or context cost.

A failed attempt retains the exact batch and request ID. Backoff doubles from one to 32 minutes without consuming fresh-batch loop budget. Loop braking applies at two layers over a rolling 15-minute window: at most three distinct batches per ask origin (so one looping sender cannot starve an unrelated sender to the same owner), and a destination ceiling of six distinct batches per owner (bounding multi-sender storms and indirect reply chains). Cross-process recovery relies on Pi Durable deduplication after lease expiry.

The native log.third entry carries requestId and each letter’s mailId and bbId using the existing handoff observability contract. The ack transaction retains only the latest receipt per owner in mail-wake. A canary batch marks blackboard rows submitted with no read timestamp. Legacy batches keep their existing status semantics. Admission does not establish review or resolution. Both remain unknown without separate evidence. No automatic reply is sent. The receiver may still need to act. Retain the mailbox on failure. Review receipt retention, stuck passive batches, paid costs and sender correlation before broad rollout. Roll back on duplicate admissions, rising blocked counts or unacceptable cost.
