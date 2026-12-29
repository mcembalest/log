# Passive feedback index

Set threads.feedbackIndex to passive for new screen feedback. Restore copy to resume legacy coordinator follow-ups. Main and the coordinator still receive directly addressed feedback. The server uses the resolved owner supplied by the screen. No alias or automatic fallback changes the destination.

After owner admission, feedback-index in log_state holds only the room, recipient and timestamp under an opaque key. This is an internal pointer, with no new read endpoint or room submission. A client retry with the same valid nonce and sender repairs a missing pointer. Without a valid nonce every dispatch is independent. A retry across a policy change uses the current copy policy, so drain outstanding requests before rollback. Pointers persist until removed. Confirm retention policy and review replay across policy changes before activation.

## Organ screens

threads.organFeedback (default main) treats organ threads and the Log room as passive views. Something's wrong on an organ's app screen (Topos, Todos, Usage, Workers, Library, Files, System) goes to the main chat, tagged with the related organ, and adds one plugged blackboard row (topic feedback) addressed to that organ. The organ thread is not woken and gets no copy. A retry with the same nonce adds no second input or row. Feedback from inside an artifact's own chat, organ or not, still goes straight to that thread. Set direct to restore organ delivery.
