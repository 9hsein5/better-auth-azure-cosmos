import { ErrorResponse } from "@azure/cosmos";

export function isCosmosStatus(error: unknown, status: number): boolean {
	if (error instanceof ErrorResponse) {
		return error.code === status;
	}
	// The SDK's ESM and CommonJS builds have different ErrorResponse constructors.
	// Require Cosmos response fields, not just a coincidentally matching error code.
	return error instanceof Error && "code" in error && error.code === status &&
		"substatus" in error && "activityId" in error && "requestCharge" in error;
}
