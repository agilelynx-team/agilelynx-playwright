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

## Team workspaces API3 and Env Spec v2

- Source repo: `agilelynx-app`, commit `277b4e0`, frozen API revision `2026-11-28-api3.5`, Env Spec version `2`.
- Byte-for-byte test copies of `docs/cross-repo/local-api-v3.examples.json` and `docs/cross-repo/env-spec-v2.examples.json`. The latter retains its previous digest.
- `docs/cross-repo/env-spec-v2.schema.json` is distributed byte-for-byte as `schema/env-spec-v2.schema.json` beside the referenced v1 schema. API3 DTO schema stays at the producer. SHA-256 digests and integration scope are in the [consumer receipt](../../docs/cross-repo/2026-11-28-team-workspaces-implementation.md#api35-冻结消费).

## Personal checkpoint run v1

- Byte-for-byte test copy of `agilelynx-app` `docs/cross-repo/profile-checkpoints.vectors.json` from `b07d9e9901677626f5438248224ba8fe3b4184a3`. The source Git blob is `f10bc50bcb16379de5f1336a68f70327b61a2edb`.
- Source SHA-256 and consumer evidence are in the [A5 plan](../../docs/plans/2026-12-04-a5-run-checkpoints.md).

## Failure capture file source v1

- `m3-file-sources.vectors.json` is copied byte-for-byte from `agilelynx-app` `docs/cross-repo/m3-failure-capture/file-sources.vectors.json` at `5da129dfabb5378c74bcfd057fce6c3dc652ee12`.
- The contract, digest and consumer evidence are tracked in the [M3 plan](../../docs/plans/2026-12-02-m3-failure-attempt.md#4--最终附件来源登记).

## Independent raw Trace source v1

- `raw-trace-sources.vectors.json` is copied byte-for-byte from `agilelynx-app` `docs/cross-repo/raw-trace-sources.vectors.json` at `207dd4c2d9550c3901fb2c1b7917b5a91567b7eb`.
- Producer contract, digests and consumer checks are recorded in the [raw Trace plan](../../docs/plans/2026-12-05-raw-trace-registration.md#p1--消费-app-冻结规范).
