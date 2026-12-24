import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { send } from "./http.ts";

test("concurrent cold asset requests preserve encodings, bytes and HEAD semantics", async () => {
	const bytes = Buffer.from("a test payload ".repeat(10000));
	const cache = {};
	const server = createServer((req,res) => send(req,res,{"content-type":"text/javascript"},bytes,cache));
	server.listen(0,"127.0.0.1");
	await once(server,"listening");
	const addr = server.address();
	assert.ok(addr && typeof addr !== "string");
	const get = (enc: string, method="GET") => new Promise<Buffer>((resolve,reject) => {
		request({host:"127.0.0.1",port:addr.port,method,headers:{"accept-encoding":enc}},res => {
			const chunks: Buffer[] = [];
			res.on("data",c=>chunks.push(c));
			res.on("end",()=>resolve(Buffer.concat(chunks)));
			res.on("error",reject);
		}).on("error",reject).end();
	});
	try {
		const [a,b,g,h,p] = await Promise.all([get("br"),get("br"),get("gzip"),get("br","HEAD"),get("identity")]);
		assert.deepEqual(a,b);
		assert.deepEqual(brotliDecompressSync(a),bytes);
		assert.deepEqual(gunzipSync(g),bytes);
		assert.equal(h.length,0);
		assert.deepEqual(p,bytes);
	} finally { server.close(); server.closeAllConnections(); }
});
