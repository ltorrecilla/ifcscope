# IDS evaluation dependency

Unmodified evaluation modules from Duncan Haywood's IDS Model Check, MIT licensed.
Source: https://github.com/Duncan-Haywood/oss-monorepo/tree/241225222cfe3f7d505ab7e1e10887f9cf0ea3de/ventures/ids-model-check

Pinned commit: `241225222cfe3f7d505ab7e1e10887f9cf0ea3de`.
`upstream-manifest.json` records downloaded hashes (including the Node runner and zip helper, which are not shipped).
The retained modules are unchanged. liteAECO adapters live separately under `js/webifc/qcp-ids-*`.

Schema facts derive from buildingSMART International IFC EXPRESS schemas (IFC2X3, IFC4 and IFC4X3 ADD2); IDS is a buildingSMART International standard. Schema generator and provenance: the pinned upstream `schema/gen-schema.mjs` and `schema/gen-psets.mjs`. Attribution does not imply endorsement.

Official buildingSMART test fixtures are separately licensed and are not bundled with the application. Tests download/cache them unchanged and record their pinned commit/hashes.

Keep this notice and LICENSE with the generated application. No upstream UI, analytics, remote services or model upload code is used. The consumer exposes STEP IFC only; imported transitive format readers do not expand the application's supported upload formats.
