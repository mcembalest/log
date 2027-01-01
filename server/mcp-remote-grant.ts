// Both remote adapters bind an app and its credential to exactly one explicit thread list.
// Check the tier before trusting any stored scopes: the listener expands owner grants to
// every thread, even when the raw row contains a short list. Keep the raw row for revocation.
export function remoteGrant(rows: unknown, app: string, digest: string) {
	if (!Array.isArray(rows)) return;
	const matches = rows.filter(row => row?.app === app || row?.sha256 === digest);
	if (matches.length !== 1) return;
	const grant = matches[0] as Record<string, unknown>;
	if (grant.app !== app || grant.sha256 !== digest || (grant.tier !== undefined && grant.tier !== "scoped") || grant.archived) return;
	const { threads } = grant;
	if (!Array.isArray(threads) || !threads.length || !threads.every(id => Number.isSafeInteger(id) && id > 0)) return;
	return { grant, threads };
}
