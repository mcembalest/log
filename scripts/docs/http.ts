// Render only the public compiler projection. The running handler, storage and instance never load here.
import { meshHttp } from "../../server/mesh-http.ts";
import type { ModuleRef } from "./module-reference.ts";

export function meshReference(refs: readonly ModuleRef[]) {
	const declarations = refs.find(m => m.path === "server/mesh-stream.ts")?.declarations;
	function shape(name: string) {
		const d = declarations?.find(d => d.name === name && d.exported);
		if (!d) throw new Error("Missing public Mesh type: " + name);
		if (!d.members?.length) return d.signature;
		const fields = d.members.map(m => "  " + m.signature).join("\n");
		return `type ${name} = {\n${fields}\n}`;
	}
	return {
		...meshHttp,
		snapshotType: shape("MeshSnapshot"),
		eventTypes: ["MeshEvent", "MeshPacketKind", "MeshPacket", "MeshThought"].map(shape).join("\n\n"),
		metadataTypes: ["MeshAccountSpec", "MeshDeviceSpec", "MeshDeviceLink", "MeshClientGrant"].map(shape).join("\n\n"),
	};
}
