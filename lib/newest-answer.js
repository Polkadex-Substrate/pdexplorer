// Polls of one question can be answered by different copies (each server worker keeps its own, and so does the CDN), so a
// later answer can be older than one the page already has. One keeper per page: take() gives back the newer of the answer
// and the one kept for the same question, by asOf (when the server read it, ms), and keeps it. Equal: the one just
// received. An answer without a finite asOf cannot be compared (an older server): it is taken as it is. No imports.
export function newestAnswers() {
    const kept = new Map();
    return {
        take(question, answer) {
            const was = kept.get(question);
            if (was && Number.isFinite(answer.asOf) && Number.isFinite(was.asOf) && was.asOf > answer.asOf) return was;
            kept.set(question, answer);
            return answer;
        }
    };
}
