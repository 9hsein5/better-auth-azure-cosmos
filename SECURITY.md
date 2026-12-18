# Security policy

## Reporting a security concern

Use **Report a vulnerability** on the [GitHub Security tab](https://github.com/9hsein5/better-auth-azure-cosmos/security)
if available. Otherwise, open a public issue asking the maintainer for a private
reporting channel. Do not post details in the public issue.

In the private report, include the adapter, Better Auth, Cosmos SDK and Node.js
versions, the storage layout, expected behavior and observed impact. Use synthetic
data. Do not include credentials, session tokens, connection strings, real user
records or unredacted logs.

## Deployment

Use patched releases within the [supported version ranges](./README.md#install).
Better Auth and the Cosmos SDK are peer dependencies: update them in your
application's lockfile as well as checking the adapter version.

Grant the application only the data access it needs. Provision containers separately
and verify their partition and unique-key policies before switching traffic.
Session documents contain bearer credentials even when routed by `tokenHash`.
