---
section: Added
---

- A client assembly can bring a business module's own pages into the interface: `renderStandaloneChatApp` takes `areas` written with `@work-shape/catalyst-frame`. Each area has a row in the sidebar and pages under `/w/<workspace>/m/<area>/...` beside the chat dock. An area shows only while its Module is on in the release config, and never in an embedded session. A record stays open in another workspace; the chat beside it does not. An assembly without areas is unchanged.
- An assembly can register a Module name of its own with `ownModuleName`, off by default and switched as `modules.<name>.enabled`. A Module of an assembly that lists an operation, tool, job kind or asset kind of the product stops the start.
- `clients/frame-starter` runs the shell with a sample area and no server.
