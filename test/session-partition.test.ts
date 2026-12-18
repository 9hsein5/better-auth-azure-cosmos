import {
	authFlowTestSuite,
	caseInsensitiveTestSuite,
	joinsTestSuite,
	normalTestSuite,
	testAdapter,
} from "@better-auth/test-utils/adapter";
import { cosmosAdapter, ensureAuthContainers } from "../src/index";
import { useTestDatabase } from "./cosmos";

/**
 * The same official conformance suites the single-container layout runs, against the layout that
 * partitions sessions by `/tokenHash`. Partitioning is storage-only, so Better Auth's expectations
 * are used unmodified: if the strategy changed observable adapter behaviour, these would fail.
 */
const database = useTestDatabase("session-pk");

/**
 * `container-per-model` needs a container for every model a suite touches, including the ones the
 * conformance suites define themselves and the physical names they remap to. `single-container`
 * needs none of this, which is why it never surfaced before.
 */
const MODELS = [
	"user",
	"session",
	"account",
	"verification",
	"member",
	"organization",
	"invitation",
	"team",
	"teamMember",
	"testModel",
	"oneToOneTable",
	"one_to_one_table",
	"user_custom",
	"user_table",
];
const layout = {
	kind: "container-per-model",
	sessionPartition: "tokenHash",
	accountPartition: "accountKey",
} as const;

const { execute } = await testAdapter({
	adapter: async () => cosmosAdapter(database, { layout }),
	runMigrations: async () => {
		await ensureAuthContainers(database, { layout, models: MODELS });
	},
	tests: [
		normalTestSuite(),
		authFlowTestSuite(),
		caseInsensitiveTestSuite(),
		joinsTestSuite(),
	],
	prefixTests: "session-tokenhash",
});

execute();
