# Passive feedback index

Set threads.feedbackIndex to passive for new screen feedback. Restore copy to resume legacy coordinator follow-ups. Main and the coordinator still receive directly addressed feedback. For organ screens, threads.organFeedback selects the initial destination.

After owner admission, feedback-index in log_state holds only the room, recipient and timestamp under an opaque key. This is an internal pointer, with no new read endpoint or room submission. A client retry with the same valid nonce and sender repairs a missing pointer. Without a valid nonce every dispatch is independent. The first owner input records the room and copy policy. A retry cannot turn a passive index into a wake or forward an old report to a replacement room. Older reports may have only the pointer as evidence of passive delivery. Keep those pointers until retries have drained.

## Organ screens

threads.organFeedback (default main) treats organ threads and the Log room as passive views. Something's wrong on an organ's app screen (Topos, Todos, Usage, Workers, Library, Files, System) goes to the main chat, tagged with the related organ, and adds one plugged blackboard row (topic feedback) addressed to that organ. The organ thread is not woken and gets no copy. Pi checks Main and the addressed thread in the same transaction as admission. Retries with the same sender and nonce use the first destination even across a policy change, and can restore a missing receipt. A different payload returns 409. Feedback from inside an artifact's own chat, organ or not, still goes straight to that thread. Set direct to restore organ delivery.
