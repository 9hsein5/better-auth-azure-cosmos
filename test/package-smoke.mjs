import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);

test("the public ESM and CommonJS entrypoints load the same exports", async () => {
	const esm = await import("better-auth-azure-cosmos");
	const cjs = require("better-auth-azure-cosmos");

	assert.equal(typeof esm.cosmosAdapter, "function");
	assert.equal(typeof esm.ensureAuthContainers, "function");
	assert.deepEqual(Object.keys(esm).sort(), Object.keys(cjs).sort());
});

test("all declared entrypoints exist in the build output", async () => {
	const manifestUrl = new URL("../package.json", import.meta.url);
	const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
	const entrypoints = manifest.exports["."];
	const targets = [
		manifest.main,
		manifest.module,
		manifest.types,
		...Object.values(entrypoints.import),
		...Object.values(entrypoints.require),
	];

	await Promise.all(targets.map((target) => access(new URL(target, manifestUrl))));
});

for (const format of ["ESM", "CommonJS"]) {
	test(`${format} adapter handles conflicts from the other Cosmos SDK entrypoint`, async () => {
		const adapter = format === "ESM"
			? await import("better-auth-azure-cosmos")
			: require("better-auth-azure-cosmos");
		const { ErrorResponse } = format === "ESM"
			? require("@azure/cosmos")
			: await import("@azure/cosmos");
		const layout = { kind: "container-per-model" };
		const database = {
			containers: {
				async createIfNotExists() {
					throw Object.assign(new ErrorResponse(), { code: 409 });
				},
			},
			container: () => ({
				read: async () => ({ resource: { partitionKey: { paths: ["/id"] } } }),
			}),
		};
		assert.deepEqual(
			await adapter.ensureAuthContainers(database, { layout, models: ["user"] }),
			["user"],
		);

		let reads = 0;
		const item = {
			read: async () => ({ resource: { id: "row", _etag: String(++reads) } }),
			async delete({ accessCondition }) {
				if (accessCondition.condition === "1") {
					throw Object.assign(new ErrorResponse(), { code: 412 });
				}
				assert.equal(accessCondition.condition, "2");
			},
		};
		const db = adapter.cosmosAdapter({ container: () => ({ item: () => item }) }, { layout })({});
		const target = { model: "user", where: [{ field: "id", value: "row" }] };
		await db.delete(target);
		assert.equal(reads, 2);
		item.delete = async () => { throw Object.assign(new ErrorResponse(), { code: 404 }); };
		assert.equal(await db.consumeOne(target), null);
		const unrelated = Object.assign(new Error("not a Cosmos response"), { code: 404 });
		item.delete = async () => { throw unrelated; };
		await assert.rejects(db.delete(target), (error) => error === unrelated);
	});
}
