// What a validator view says when its multisig review ended 'closed' (lib/multisig-view.js onEnd). The review's own
// text comes first and alone: it is there when a submission is not confirmed or the call ran in part, so no "again"
// is added. A call that ran and failed as a whole was rolled back by the chain.
// next: the view's own last sentence, for example "Sign again when you are ready."
export function multisigClosedText(end, next) {
    if (end && end.text) return end.text;
    return (end && end.ranFailed ? 'The multisig call ran and failed. The stash was not changed. ' : 'The multisig review closed without recording an approval. ') + next;
}
