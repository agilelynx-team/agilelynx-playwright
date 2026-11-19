# Vector source

## Env Spec v1

- Source repo: `agilelynx-app`
- Vectors: `src-tauri/tests/fixtures/env-spec-vectors.json` (copied byte-for-byte)
- Schema: `docs/cross-repo/env-spec.schema.json` (copied byte-for-byte to `schema/env-spec.schema.json`)
- Commit: `394b544`
- Copied on: 2026-10-30
- Update 394b544: added 4 integer-valued-float vectors (37 → 41); integer-valued floats (130.0, 1.0, 1280.0) are integers, fractional (130.5) is a `type` error.

## Profile access v1

- Source repo: `agilelynx-app`, `main/d6c8a5c` working tree.
- Source: `docs/cross-repo/profile-access-v1.examples.json`, copied byte-for-byte to `test/vectors/profile-access-v1.examples.json` on 2026-11-19.
- Fixture revision: `2026-11-19-p2.1`, `fixtureSchemaVersion:1`; API path v1 / `apiVersion:2`, snapshot `schemaVersion:1`.
- Vector SHA-256: `c11f642182c0db09f5943a676dc0facc0ab730754bf82507e0fdf113ce6e8c0b`.
- Contract at vector copy time: app `docs/cross-repo/local-api-shape.md`, revision `2026-11-19-p2.1`, SHA-256 `5848b44ed5f7ca392c6dd0b4ca6cd2bc151509b33e2ec66d6c1c8c9f617d8b4b`. Later contract clarifications are tracked in the package's [execution record](../../docs/cross-repo/2026-11-19-pricing-b-implementation.md); an unchanged fixture does not freeze the contract.
- Synthetic IDs, CDP port and display messages are normalized by the producer. Compatibility sentinels define no product code. The copy supplies consumer tests, not entitlement policy or proof of real-app acceptance.
- Update only after reviewing the producer revision and recording its new digest; verify byte equality across repos explicitly. Tests read the local copy and do not require a sibling checkout.
