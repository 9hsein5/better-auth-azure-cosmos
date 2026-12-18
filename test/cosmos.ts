import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { Agent, get } from "node:https";
import { buffer } from "node:stream/consumers";
import { CosmosClient, type Database } from "@azure/cosmos";
import { afterAll, beforeAll } from "vitest";

const EMULATOR_KEY =
	"C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEHLM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPMbIZnqyMsEcaGQy67XIw/Jw==";
const endpoint = new URL(process.env.COSMOS_ENDPOINT ?? "https://127.0.0.1:8081");
const local = endpoint.hostname === "127.0.0.1" || endpoint.hostname === "localhost";
if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
	endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
	throw new Error("COSMOS_ENDPOINT must be an HTTPS account origin.");
}
if (!local && (process.env.COSMOS_ALLOW_REMOTE_TESTS !== "true" || !process.env.COSMOS_KEY)) {
	throw new Error("Remote tests create and delete databases. Use a dedicated test account, COSMOS_KEY and COSMOS_ALLOW_REMOTE_TESTS=true.");
}

// Bootstrap only the loopback emulator's public certificate, without sending credentials.
async function emulatorCertificate(): Promise<Buffer> {
	const response = await new Promise<IncomingMessage>((resolve, reject) => {
		get(new URL("/_explorer/emulator.pem", endpoint), {
			agent: false,
			rejectUnauthorized: false,
			signal: AbortSignal.timeout(10_000),
		}, resolve).on("error", reject);
	});
	if (response.statusCode !== 200) {
		response.resume();
		throw new Error(`Cannot fetch Cosmos emulator certificate: HTTP ${response.statusCode}.`);
	}
	return buffer(response);
}

const agent = local ? new Agent({ ca: await emulatorCertificate(), keepAlive: true }) : undefined;
const client = new CosmosClient({
	endpoint: endpoint.origin,
	key: process.env.COSMOS_KEY ?? EMULATOR_KEY,
	...(agent && { agent, connectionPolicy: { enableEndpointDiscovery: false } }),
});
const databases: Database[] = [];

export async function createTestDatabase(id: string): Promise<Database> {
	// An existing database must never become part of this suite's cleanup.
	const { database } = await client.databases.create({ id });
	databases.push(database);
	return database;
}

export function useTestDatabase(prefix: string): Database {
	const id = `${prefix}-${randomUUID()}`;
	beforeAll(async () => {
		await createTestDatabase(id);
	});
	return client.database(id);
}

afterAll(async () => {
	try {
		const results = await Promise.allSettled(databases.map((database) => database.delete()));
		const failures = results.filter((result) => result.status === "rejected");
		if (failures.length > 0) {
			throw new AggregateError(failures.map((result) => result.reason), "Cosmos test database cleanup failed.");
		}
	} finally {
		client.dispose();
		agent?.destroy();
	}
});
