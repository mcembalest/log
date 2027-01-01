// The Library's declared operations (server/operations.ts): one declaration per operation, the single source for its
// dispatch (library-plugin.ts binds the handler by id) and its rows in the generated HTTP Reference. Data only.
import { defineOperation } from "../server/operations.ts";

/** GET /api/library/provenance?path=… (alias /api/ref/provenance): library/provenance.ts makeProvenance. */
export const LIBRARY_PROVENANCE = defineOperation({
	id: "library.provenance",
	method: "GET",
	path: "/api/library/provenance",
	aliases: ["/api/ref/provenance"],
	query: ["path"],
});

export const LIBRARY_OPERATIONS = Object.freeze([LIBRARY_PROVENANCE]);
