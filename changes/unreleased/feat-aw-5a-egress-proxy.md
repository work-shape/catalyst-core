---
section: Added
---

- **Execution profiles and boxes with network (AW-5a):** an agent step with `workspace: true`
  can name `profile:`, an execution profile of the instance: an image key of the release,
  limits within the release's, and a network that is `none` or an allowlist of `{host, port}`
  rules (an exact name or one leading `*.` label, port 443 by default, never an address or a
  range). `packages.pypi` and `packages.npm` add a mirror's rule and set `PIP_INDEX_URL` or
  `npm_config_registry` in the box. The release ships `standard`, without network. Profiles
  are managed through `execution_profiles.list|get|put|delete` and `catalyst execution-profile
list|get|put|delete`, behind the new module `agentWorkspaces` (off by default) and the new
  right `execution_profiles.manage`, which administrators hold; each change is audited as
  `execution_profile.updated` with the name and hosts. Publishing a Workflow whose step names a
  profile with network names its hosts in the publish question and pins that network to the
  published revision: a box of it refuses to start (`execution_profile_changed`) once the
  profile reaches more than the pin; a profile the instance does not have is refused.
  A box with network gets an internal network of its own and a sidecar, `sandbox-egress-proxy`,
  from the runner image: HTTP `CONNECT` to a listed name only, resolved by the proxy and refused
  on any private, loopback, link-local, metadata or reserved address, then only a TLS ClientHello
  whose server name is that name and that carries no Encrypted Client Hello. Refused tunnels show
  in the command's result as `blocked: host:port`. A box with network runs only under gVisor
  (`sandboxed_runtime_unavailable`) and only on Docker 26.0.0, 25.0.5 or 23.0.11 or later
  (`internal_dns_unsafe`); `infrastructure.sandbox.allowNetworkWithoutSandboxedRuntime: true`
  lets it run without gVisor on a development machine and is refused with
  `instance.holdsProductionData: true` or a remote `endpoint`. `instance.holdsProductionData` is
  new, and config validation requires it, `true` or `false`, wherever `agentWorkspaces` runs
  boxes on Docker. On an instance with production data a profile with network needs a separate
  sandbox host (`separate_host_required`): an endpoint on another machine, never loopback,
  `localhost` or a socket. Without an endpoint the Docker client runs without `DOCKER_HOST` and
  `DOCKER_CONTEXT`. The host requirements are in the new docs page _Sandbox host and
  box network_.
  The shared check of outside addresses, which web access and Connections use too, now also
  refuses local-use NAT64 addresses (`64:ff9b:1::/48`).
