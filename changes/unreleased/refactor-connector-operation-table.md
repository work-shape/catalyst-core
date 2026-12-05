---
section: Changed
---

- **Connections:** `defineConnectorOperations` keeps a Connector type's operations in one table: each entry holds the name, description, zod input and output schema, proposed effect and handler. It publishes the catalog and calls an operation by name, parsing the input once (`input_invalid`) and checking the answer against the output schema (`output_invalid`), so no operation is listed without a handler. The `imap` type uses it; its catalog is unchanged.
