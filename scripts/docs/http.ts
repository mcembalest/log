// Render only the public compiler projection. The running handlers, storage and instance never load here.
import { fileHttp } from "../../files/file-http.ts";
import { configHttp } from "../../server/config-http.ts";
import { meshHttp } from "../../server/mesh-http.ts";
export { httpRoutes, renderRouteIndex } from "./http-index.ts";
import type { ModuleRef } from "./module-reference.ts";

function shapes(refs: readonly ModuleRef[], path: string, ...names: string[]) {
	const declarations = refs.find(m => m.path === path)?.declarations;
	return names.map(name => {
		const d = declarations?.find(d => d.name === name && d.exported);
		if (!d) throw new Error(`Missing public HTTP type: ${path}#${name}`);
		if (!d.members?.length) return d.signature;
		const fields = d.members.map(m => "  " + m.signature).join("\n");
		return `type ${name} = {\n${fields}\n}`;
	}).join("\n\n");
}

export function meshReference(refs: readonly ModuleRef[]) {
	const file = "server/mesh-stream.ts";
	return {
		...meshHttp,
		snapshotType: shapes(refs, file, "MeshSnapshot"),
		eventTypes: shapes(refs, file, "MeshEvent", "MeshPacketKind", "MeshPacket", "MeshThought"),
		metadataTypes: shapes(refs, file, "MeshAccountSpec", "MeshDeviceSpec", "MeshDeviceLink", "MeshClientGrant"),
	};
}

export function configReference(refs: readonly ModuleRef[]) {
	const file = "server/config-api.ts";
	return {
		...configHttp,
		viewType: shapes(refs, file, "ConfigRead", "ConfigSetting", "SyncStatus"),
		fileType: shapes(refs, file, "ConfigFileRead"),
		sourceTypes: [
			shapes(refs, "server/define-log.ts", "ConfigSourceMeta", "ConfigFileKind"),
			shapes(refs, "server/config-ir.ts", "ConstraintResult"),
			shapes(refs, "server/config.ts", "Overrides", "Change"),
		].join("\n\n"),
		evidenceType: shapes(refs, "server/config-evidence.ts", "ConfigEvidenceSnapshot", "ViewportSample", "Quantiles", "ConfigProposal"),
	};
}

export function fileReference(refs: readonly ModuleRef[]) {
	const file = "files/files.ts";
	return {
		...fileHttp,
		lookupType: shapes(refs, file, "FileAtPath"),
		readType: shapes(refs, file, "FileRead"),
		versionType: shapes(refs, file, "FileVersion"),
	};
}
