---
section: Changed
---

- **Server:** What a read or a list of assets answers that only one kind knows is now the kind's own: a registered kind brings `reads` (`AssetKindReads`), with `listPage` for the entries of a list, `detail` for the fields of one asset's read, `heldSaveDecider` for who decides a held save beside the policy's approvers, and `publishesWith` for the Workflows one publish makes live with it. The agent, skill, Connection, App and Workflow kinds carry the reads `asset-read-service.ts` held as branches on the kind's name, so a new kind adds its fields without editing the read service. The instance's registry holds `InstanceAssetKind`, the asset workflow's kind with `reads`. No behaviour changes.
