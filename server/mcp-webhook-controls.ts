import { ProtocolError, type McpServer, type ServerCapabilities } from "@modelcontextprotocol/server";
import { EVENTS_LIST_METHOD, EVENTS_SUBSCRIBE_METHOD, EVENTS_UNSUBSCRIBE_METHOD, EventsError } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { descriptions, threadEventInput, threadEventPayload } from "./mcp-events.ts";
import type { Owner, webhooks } from "./mcp-webhooks.ts";

const inputSchema = z.toJSONSchema(threadEventInput);
const payloadSchema = z.toJSONSchema(threadEventPayload);
const controls = [EVENTS_SUBSCRIBE_METHOD, EVENTS_UNSUBSCRIBE_METHOD] as const;

// The SDK's webhook store does not persist a delivery watermark. Keep SDK polling
// and transport negotiation, but dispatch the two lease operations to Log.
export function registerWebhookControls(mcp: McpServer, owner: Owner, hooks: ReturnType<typeof webhooks>) {
	const server = mcp.server;
	async function control(params: unknown, remove: boolean) {
		try { return await hooks.control(owner, params, remove); }
		catch (e) {
			if (e instanceof EventsError) {
				if (owner.profile === "openai" && e.kind === "callbackEndpointError")
					throw new ProtocolError(-32015, "Verification failed", e.data);
				throw e;
			}
			throw new EventsError("forbidden", "Unavailable");
		}
	}
	if (owner.profile === "openai") {
		// The draft profile is selected by a local app grant, never inferred from
		// a user agent or an invented client capability.
		server.registerCapabilities({ events: {} } as ServerCapabilities);
		server.setRequestHandler(EVENTS_LIST_METHOD, { params: z.looseObject({}).optional() }, () => ({
			events: Object.entries(descriptions).map(([name, description]) => ({
				name, description, delivery: ["webhook"], inputSchema, payloadSchema,
			})),
		}));
		for (const method of controls) {
			server.setRequestHandler(method, { params: z.looseObject({}) }, params => control(params, method === EVENTS_UNSUBSCRIBE_METHOD));
		}
		return;
	}
	server.use(EVENTS_LIST_METHOD, async (request, ctx, next) => {
		const result = await next(request, ctx);
		if (Array.isArray(result.events)) result.events = result.events.map(event => Object.hasOwn(descriptions, event.name) ? { ...event, delivery: ["poll", "webhook"] } : event);
		return result;
	});
	for (const method of controls) {
		server.use(method, request => control(request.params, method === EVENTS_UNSUBSCRIBE_METHOD));
	}
}
