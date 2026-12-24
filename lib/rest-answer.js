// What a page may take from an answer of the REST API. The server can answer 200 with the data it had and an error beside it
// (its node link is down), and a failed request can carry an empty list. So: data is used whenever there is some; an error
// or a failed status with nothing to show throws; an empty answer that worked is an answer. No imports.
export function usable(response, data, key) {
    const v = data ? data[key] : null;
    if (Array.isArray(v) ? v.length : v != null) return data;
    if (data && data.error) throw new Error(data.error);
    if (response && response.ok === false) throw new Error(`HTTP ${response.status}`);
    return data;
}
