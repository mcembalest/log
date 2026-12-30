// Shared by the web HTTP handler and the offline reference. No instance or database imports.
export const meshHttp = {
	method: "GET",
	snapshot: "/api/mesh/snapshot",
	stream: "/api/mesh/stream",
	initial: "mesh:snapshot",
	update: "mesh:event",
	recent: 32,
	heartbeatMs: 25_000,
} as const;
