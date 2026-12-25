import { gateway } from "../server/mcp-gateway.ts";
import { loadGatewayConfig } from "../server/mcp-resource-auth.ts";

try {
	if (process.argv.length !== 3) throw Error();
	const config = loadGatewayConfig(process.argv[2]);
	const server = gateway(config);
	server.on("error", () => { console.error("MCP gateway listener unavailable"); process.exitCode = 1; });
	server.listen(config.listenPort, "127.0.0.1", () => console.info("Read-only MCP gateway listening on loopback"));
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
} catch {
	console.error("Provide a valid private gateway config with node scripts/mcp-gateway.ts /absolute/path/config.json");
	process.exitCode = 1;
}
