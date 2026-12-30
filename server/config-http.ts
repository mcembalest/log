// The read routes and query conventions used by both the handler and the offline reference.
export const configHttp = {
	method: "GET",
	view: "/api/config",
	file: "/api/config/file",
	evidence: "/api/config/evidence",
	generations: 30,
	full: ["all", "1"],
	omitSource: ["ir", "0"],
	window: { param: "days", default: 7, max: 30 },
} as const;
