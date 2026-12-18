import { randomUUID } from "node:crypto";

import { ErrorResponse } from "@azure/cosmos";
import type { Database } from "@azure/cosmos";
import { describe, expect, it } from "vitest";

import { ensureAuthContainers } from "../src/index";
import { createTestDatabase } from "./cosmos";

/**
 * A partition key cannot be changed after a container is created, so adopting the session strategy
 * against an existing `/id` container would silently route every write to the wrong key. Bootstrap
 * must refuse rather than hand back the incompatible container.
 */
const tokenHashLayout = { kind: "container-per-model", sessionPartition: "tokenHash" } as const;
const idLayout = { kind: "container-per-model" } as const;
const accountKeyLayout = { kind: "container-per-model", accountPartition: "accountKey" } as const;

const freshDatabase = () => createTestDatabase(`pk-guard-${randomUUID()}`);

const sessionPaths = async (database: Database): Promise<string[] | undefined> => {
	const { resource } = await database.container("session").read();
	return resource?.partitionKey?.paths;
};

describe("session container partition-key validation", () => {
	it("creates the session container on /tokenHash when none exists", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: tokenHashLayout, models: ["session"] });
		expect(await sessionPaths(database)).toStrictEqual(["/tokenHash"]);
	}, 120_000);

	it("is idempotent against an existing /tokenHash container", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: tokenHashLayout, models: ["session"] });
		await expect(
			ensureAuthContainers(database, { layout: tokenHashLayout, models: ["session"] }),
		).resolves.toStrictEqual(["session"]);
		expect(await sessionPaths(database)).toStrictEqual(["/tokenHash"]);
	}, 120_000);

	it("refuses an existing /id session container instead of returning it", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: idLayout, models: ["session"] });

		await expect(
			ensureAuthContainers(database, { layout: tokenHashLayout, models: ["session"] }),
		).rejects.toThrow(/partition key/iu);

		// The existing container is left exactly as it was; nothing is mutated or recreated.
		expect(await sessionPaths(database)).toStrictEqual(["/id"]);
	}, 120_000);

	it("refuses an existing container partitioned on something unexpected", async () => {
		const database = await freshDatabase();
		await database.containers.createIfNotExists({
			id: "session",
			partitionKey: { paths: ["/userId"] },
		});

		await expect(
			ensureAuthContainers(database, { layout: tokenHashLayout, models: ["session"] }),
		).rejects.toThrow(/partition key/iu);
		expect(await sessionPaths(database)).toStrictEqual(["/userId"]);
	}, 120_000);

	it("still expects /id for the default configuration", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: idLayout, models: ["session", "user"] });
		expect(await sessionPaths(database)).toStrictEqual(["/id"]);

		// And the default refuses a container someone created on /tokenHash.
		const other = await freshDatabase();
		await ensureAuthContainers(other, { layout: tokenHashLayout, models: ["session"] });
		await expect(
			ensureAuthContainers(other, { layout: idLayout, models: ["session"] }),
		).rejects.toThrow(/partition key/iu);
	}, 180_000);
});

/**
 * The partition key is only half of what makes `(providerId, accountId)` enforceable: without the
 * unique key policy the container accepts duplicates, while the layout still reports the
 * constraint as enforced and the startup warning stays silent about it. A container carrying the
 * right partition key therefore cannot be accepted on that basis alone.
 */
describe("account container unique-key validation", () => {
	const accountUniqueKeys = async (database: Database): Promise<string[][]> => {
		const { resource } = await database.container("account").read();
		return (resource?.uniqueKeyPolicy?.uniqueKeys ?? []).map((key) => key.paths ?? []);
	};

	it("creates the account container with the policy the constraint depends on", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] });
		expect(await accountUniqueKeys(database)).toStrictEqual([["/providerId", "/accountId"]]);
	}, 120_000);

	it("is idempotent against an account container that already carries the policy", async () => {
		const database = await freshDatabase();
		await ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] });
		await expect(
			ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] }),
		).resolves.toStrictEqual(["account"]);
	}, 120_000);

	it("refuses a correctly partitioned account container that has no unique key policy", async () => {
		const database = await freshDatabase();
		// Provisioned by hand or by IaC: right partition key, so the partition check passes.
		await database.containers.createIfNotExists({
			id: "account",
			partitionKey: { paths: ["/accountKeyHash"] },
		});

		await expect(
			ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] }),
		).rejects.toThrow(/unique key/iu);
		expect(await accountUniqueKeys(database)).toStrictEqual([]);
	}, 120_000);

	it("refuses an account container whose unique key policy constrains the wrong fields", async () => {
		const database = await freshDatabase();
		await database.containers.createIfNotExists({
			id: "account",
			partitionKey: { paths: ["/accountKeyHash"] },
			uniqueKeyPolicy: { uniqueKeys: [{ paths: ["/accountId"] }] },
		});

		await expect(
			ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] }),
		).rejects.toThrow(/unique key/iu);
	}, 120_000);

	it("refuses the account container shape that 0.4.x created", async () => {
		const database = await freshDatabase();
		// 0.4.x hashed the Better Auth 1.7.0-1.7.2 `issuer` field and constrained that pair. Same
		// partition path, so only the unique key policy can tell the two layouts apart.
		await database.containers.createIfNotExists({
			id: "account",
			partitionKey: { paths: ["/accountKeyHash"] },
			uniqueKeyPolicy: { uniqueKeys: [{ paths: ["/issuer", "/accountId"] }] },
		});

		await expect(
			ensureAuthContainers(database, { layout: accountKeyLayout, models: ["account"] }),
		).rejects.toThrow(/unique key/iu);
		// Refused, not repaired: the policy is immutable, so the old container is left as it was.
		expect(await accountUniqueKeys(database)).toStrictEqual([["/issuer", "/accountId"]]);
	}, 120_000);

	it("validates the winning container after a concurrent create reports conflict", async () => {
		const database = await freshDatabase();
		await database.containers.createIfNotExists({
			id: "account",
			partitionKey: { paths: ["/accountKeyHash"] },
		});

		const conflict = new ErrorResponse();
		conflict.code = 409;
		const raced = {
			containers: {
				createIfNotExists: async () => Promise.reject(conflict),
			},
			container: (id: string) => database.container(id),
		} as unknown as Database;

		await expect(
			ensureAuthContainers(raced, { layout: accountKeyLayout, models: ["account"] }),
		).rejects.toThrow(/unique key/iu);
	}, 120_000);
});
