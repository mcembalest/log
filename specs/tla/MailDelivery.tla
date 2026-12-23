---- MODULE MailDelivery ----
(* Formal model of Log inter-thread mail delivery (harness/mail.ts).
 * Compares:
 *   Buggy (TAKE_BEFORE_SUBMIT = TRUE): removes from mailbox & marks read before durable submit -> crash loses mail.
 *   Fixed (TAKE_BEFORE_SUBMIT = FALSE): stamps sticky batchId, submits with pi-durable requestId, then atomically acks
 *   mailbox + blackboard -> crash anywhere preserves exact-once delivery with zero loss and zero duplicates.
 *)
EXTENDS Naturals

CONSTANT TAKE_BEFORE_SUBMIT

VARIABLES
    mailbox,       \* "present" | "claimed" | "empty"
    bbRead,        \* BOOLEAN: blackboard row marked read
    durableCount,  \* 0..2: how many times pi-durable actually stored the message
    reqCommitted,  \* BOOLEAN: pi-durable requestId table holds this batchId
    inflight       \* "idle" | "taken" | "submitted"

vars == <<mailbox, bbRead, durableCount, reqCommitted, inflight>>

Init ==
    /\ mailbox = "present"
    /\ bbRead = FALSE
    /\ durableCount = 0
    /\ reqCommitted = FALSE
    /\ inflight = "idle"

\* Old buggy protocol: delete + markRead BEFORE submit
BuggyTake ==
    /\ TAKE_BEFORE_SUBMIT = TRUE
    /\ inflight = "idle"
    /\ mailbox = "present"
    /\ mailbox' = "empty"
    /\ bbRead' = TRUE
    /\ inflight' = "taken"
    /\ UNCHANGED <<durableCount, reqCommitted>>

BuggySubmit ==
    /\ TAKE_BEFORE_SUBMIT = TRUE
    /\ inflight = "taken"
    /\ durableCount' = durableCount + 1
    /\ reqCommitted' = TRUE
    /\ inflight' = "idle"
    /\ UNCHANGED <<mailbox, bbRead>>

\* New fixed protocol: claim batch in-place (retain), submit with requestId (dedup), atomic ack
FixedClaim ==
    /\ TAKE_BEFORE_SUBMIT = FALSE
    /\ inflight = "idle"
    /\ mailbox = "present"
    /\ mailbox' = "claimed"
    /\ inflight' = "taken"
    /\ UNCHANGED <<bbRead, durableCount, reqCommitted>>

FixedRetryClaim ==
    /\ TAKE_BEFORE_SUBMIT = FALSE
    /\ inflight = "idle"
    /\ mailbox = "claimed"
    /\ inflight' = "taken"
    /\ UNCHANGED <<mailbox, bbRead, durableCount, reqCommitted>>

FixedSubmit ==
    /\ TAKE_BEFORE_SUBMIT = FALSE
    /\ inflight = "taken"
    /\ IF reqCommitted
       THEN UNCHANGED <<durableCount, reqCommitted>>
       ELSE /\ durableCount' = durableCount + 1
            /\ reqCommitted' = TRUE
    /\ inflight' = "submitted"
    /\ UNCHANGED <<mailbox, bbRead>>

FixedAck ==
    /\ TAKE_BEFORE_SUBMIT = FALSE
    /\ inflight = "submitted"
    /\ mailbox' = "empty"
    /\ bbRead' = TRUE
    /\ inflight' = "idle"
    /\ UNCHANGED <<durableCount, reqCommitted>>

\* Crash at any in-flight point resets volatile inflight state; durable SQLite state survives
Crash ==
    /\ inflight # "idle"
    /\ inflight' = "idle"
    /\ UNCHANGED <<mailbox, bbRead, durableCount, reqCommitted>>

\* Terminal idle stutter once mail is delivered
Done ==
    /\ mailbox = "empty"
    /\ inflight = "idle"
    /\ UNCHANGED vars

Next ==
    \/ BuggyTake \/ BuggySubmit
    \/ FixedClaim \/ FixedRetryClaim \/ FixedSubmit \/ FixedAck
    \/ Crash \/ Done

Spec == Init /\ [][Next]_vars

\* Safety invariant 1: No mail loss (if mailbox is empty and idle, message MUST be in durable store)
NoLoss == (mailbox = "empty" /\ inflight = "idle") => durableCount >= 1

\* Safety invariant 2: No duplicates (pi-durable never stores the same batch twice)
NoDuplicate == durableCount <= 1

\* Safety invariant 3: Blackboard never marked read unless durably committed (or in-flight about to fail)
ReadImpliesDurable == (bbRead /\ inflight = "idle") => durableCount = 1

Safe == NoLoss /\ NoDuplicate /\ ReadImpliesDurable
====
