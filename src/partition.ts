import { createHash } from "node:crypto";

import type { AuthDocument } from "./document";

/**
 * Better Auth resolves the session credential by `token` on the highest-frequency read path, so a
 * session container partitioned by `/id` forces that lookup to run without a partition key. This
 * module derives a partition key from the token instead.
 *
 * The document retains the bearer token. Only its SHA-256 digest becomes partition-key material.
 */
export const SESSION_MODEL = "session";
export const SESSION_TOKEN_FIELD = "token";
export const SESSION_TOKEN_HASH_FIELD = "tokenHash";

export type SessionPartitionStrategy = "id" | "tokenHash";

/** Lowercase hexadecimal, one stable encoding everywhere a token hash is produced or compared. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Reads the hash a stored session routes on, deriving it from the token when the field is absent so
 * a document written before the field existed still resolves.
 */
export function sessionTokenHashOf(document: AuthDocument): string | null {
  const stored = document[SESSION_TOKEN_HASH_FIELD];
  if (typeof stored === "string" && stored.length > 0) {
    return stored;
  }
  const token = document[SESSION_TOKEN_FIELD];
  return typeof token === "string" ? hashSessionToken(token) : null;
}

/** Writes must derive the partition from the source fields, never from a supplied hash. */
export function deriveSessionTokenHash(document: AuthDocument): string {
	const token = document[SESSION_TOKEN_FIELD];
	if (typeof token !== "string") {
		throw new Error("The session partition requires a string token.");
	}
	return hashSessionToken(token);
}

export const RATE_LIMIT_MODEL = "rateLimit";
export const RATE_LIMIT_KEY_FIELD = "key";
export const RATE_LIMIT_KEY_HASH_FIELD = "keyHash";

export type RateLimitPartitionStrategy = "id" | "key";

/** Lowercase hexadecimal, matching `hashSessionToken`. */
export function hashRateLimitKey(key: string): string {
	return createHash("sha256").update(key, "utf8").digest("hex");
}

export function rateLimitKeyHashOf(document: AuthDocument): string | null {
	const stored = document[RATE_LIMIT_KEY_HASH_FIELD];
	if (typeof stored === "string" && stored.length > 0) {
		return stored;
	}
	const key = document[RATE_LIMIT_KEY_FIELD];
	return typeof key === "string" ? hashRateLimitKey(key) : null;
}

export function deriveRateLimitKeyHash(document: AuthDocument): string {
	const key = document[RATE_LIMIT_KEY_FIELD];
	if (typeof key !== "string") {
		throw new Error("The rateLimit partition requires a string key.");
	}
	return hashRateLimitKey(key);
}

/**
 * Better Auth resolves an account with `findAccountOwnerByKey({ providerId, accountId })`.
 * A Cosmos unique key is only enforced within a logical partition, so hashing exactly those
 * fields puts every colliding row in one partition. The accountKey layout enforces the pair
 * even when the application's Better Auth schema does not declare that unique index.
 */
export const ACCOUNT_MODEL = "account";
export const ACCOUNT_PROVIDER_ID_FIELD = "providerId";
export const ACCOUNT_ID_FIELD = "accountId";
export const ACCOUNT_KEY_HASH_FIELD = "accountKeyHash";

export type AccountPartitionStrategy = "id" | "accountKey";

/** Lowercase hexadecimal, matching `hashSessionToken`. Both halves stay verbatim. */
export function hashAccountKey(providerId: string, accountId: string): string {
	return createHash("sha256").update(`${providerId}\u0000${accountId}`, "utf8").digest("hex");
}

export function accountKeyHashOf(document: AuthDocument): string | null {
	const stored = document[ACCOUNT_KEY_HASH_FIELD];
	if (typeof stored === "string" && stored.length > 0) {
		return stored;
	}
	const providerId = document[ACCOUNT_PROVIDER_ID_FIELD];
	const accountId = document[ACCOUNT_ID_FIELD];
	return typeof providerId === "string" && typeof accountId === "string"
		? hashAccountKey(providerId, accountId)
		: null;
}

export function deriveAccountKeyHash(document: AuthDocument): string {
	const providerId = document[ACCOUNT_PROVIDER_ID_FIELD];
	const accountId = document[ACCOUNT_ID_FIELD];
	if (typeof providerId !== "string" || typeof accountId !== "string") {
		throw new Error("The account partition requires string providerId and accountId fields.");
	}
	return hashAccountKey(providerId, accountId);
}
