import {
	authFlowTestSuite,
	caseInsensitiveTestSuite,
	joinsTestSuite,
	normalTestSuite,
	testAdapter,
} from "@better-auth/test-utils/adapter";
import { cosmosAdapter, ensureAuthContainers } from "../src/index";
import { useTestDatabase } from "./cosmos";

const database = useTestDatabase(process.env.COSMOS_DATABASE ?? "better-auth-adapter-tests");
const layout = { kind: "single-container" } as const;

const { execute } = await testAdapter({
	adapter: async () => cosmosAdapter(database, { layout }),
	runMigrations: async () => {
		await ensureAuthContainers(database, { layout });
	},
	tests: [
		normalTestSuite(),
		authFlowTestSuite(),
		caseInsensitiveTestSuite(),
		joinsTestSuite(),
	],
	prefixTests: "single-container",
});

execute();
