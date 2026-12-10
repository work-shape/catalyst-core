---
title: Sandbox host and box network
description: What a host that runs agent step boxes with network needs, and how execution profiles give a box its hosts.
---

An agent step with `workspace: true` runs its commands in a box: one container per run, kept between its commands. A box has no network unless its step names an **execution profile** whose network is an allowlist. Such a box reaches the internet through one door only, the egress proxy that starts beside it.

## Execution profiles

An execution profile is a record of the instance: an image key of the release, limits within the release's, and a network that is `none` or a list of rules `{host, port}`. A host is an exact name or one leading `*.` label (`*.example.org` stands for `files.example.org`, not `a.b.example.org`); the port defaults to 443. A wildcard rule lets the box pick any name in that zone, and each name the box asks for is looked up by the proxy: the box can reach that zone's nameserver through those lookups. An IP address or a range is refused. `packages.pypi` and `packages.npm` name a package mirror: each becomes a rule, and the box gets `PIP_INDEX_URL` or `npm_config_registry`. A mirror address with a user, a password or a query is refused; its path is shown and stored as configuration, so it must hold no secret either. The release ships `standard`, without network, which is not changed or removed.

Only an instance admin manages profiles (the right `execution_profiles.manage`), with the module `agentWorkspaces` on:

```sh
catalyst execution-profile list
catalyst execution-profile get python-packages
catalyst execution-profile put python-packages --from profile.json
catalyst execution-profile delete python-packages
```

```json
{
  "network": { "mode": "allowlist", "allow": [{ "host": "files.pythonhosted.org" }] },
  "packages": { "pypi": "https://pypi.org/simple" },
  "limits": { "memoryBytes": 1073741824 }
}
```

Each change is audited as `execution_profile.updated` with the profile's name and hosts. A Workflow's agent step names one with `profile: python-packages`; publishing it names the hosts in the publish question and pins that network to the published revision, and a profile the instance does not have is refused. Once the profile reaches more than the pin, a new host or network where it had none, a box of that revision refuses to start (`execution_profile_changed`) until the Workflow is published again; a narrower profile runs.

An allowlist bounds where a box connects, not what it says there: a listed host on a shared CDN can carry data onward. List hosts you would let the box send to.

## A box with a browser

A profile with `image: agent-workspace` runs its box from the release's `agent-workspace` image: the runner image with Chromium and Playwright for Python and Node. A script launches the browser as Playwright's default headless launch does (`p.chromium.launch()`, `chromium.launch()`), or runs `chromium --headless`. Chromium goes through the box's proxy by `HTTPS_PROXY`, so it reaches the profile's hosts and nothing else, and a managed policy turns off its Encrypted Client Hello, which the proxy would refuse. Each launch starts with a fresh, empty profile: no sign-in, cookie or credential is in the image or outlives the launch. A policy turns off signing in to the browser, and a profile folder a script keeps under `/workspace` (`--user-data-dir`, `launch_persistent_context`) is never saved as files of the step. Without network the browser still renders the box's own files. A box of this image may run 512 processes, as Chromium's threads count as processes; its memory is the profile's.

Screenshots and other files the step saves in its workspace show on the run page under the step, images with a preview, to whoever may read the run's data.

The deployment supplies the image per release in `EXECUTION_WORKSPACE_AGENT_WORKSPACE_IMAGE` of the workspace command worker (`catalyst-deploy` writes it as `AGENT_WORKSPACE_IMAGE` into the host's env file, empty where the release has no such image; once set, the variable wins over `infrastructure.sandbox.agentWorkspaceImage`, also when empty). Where it does not, a box of such a profile fails as it starts with `execution_profile_image`.

## The egress proxy

Each box with network gets two networks of its own and a sidecar, `sandbox-egress-proxy`, from the runner image:

- The box sits on an `--internal` network alone with the sidecar. The host has no address there, the box's DNS server answers nothing, and its `HTTPS_PROXY` and `HTTP_PROXY` name the sidecar.
- The sidecar takes HTTP `CONNECT` only, to a name and port a rule lists. It resolves the name itself and refuses when any address is private, loopback, link-local, metadata, multicast or reserved, including IPv4 inside IPv6 forms. It connects to the address it checked.
- The first bytes through the tunnel must be a TLS ClientHello within 16 KiB and 5 seconds, whose server name equals the `CONNECT` host and which carries no Encrypted Client Hello. Anything else is closed before a byte leaves. TLS is not terminated. Chromium-based tools send a placeholder Encrypted Client Hello on every connection, so they are refused unless it is turned off, as the `agent-workspace` image does; Python, Node, curl, pip and npm are not.
- The sidecar runs read-only, as a non-root user, without capabilities or engine access, in 64 MiB, under gVisor where the engine has it.
- A refused tunnel shows in the command's result as `blocked: host:port`. `discard` removes the box, the sidecar and both networks.

## Host requirements

A host that runs boxes with network needs:

- **Docker Engine 26.0.0 or later** (or 25.0.5, 23.0.11): older engines forward outside names from internal networks (CVE-2024-29018). A box with network never starts on an older engine (`internal_dns_unsafe`).
- **gVisor, registered as the runtime `runsc`.** A box with network never runs without it (`sandboxed_runtime_unavailable`). On a development machine without gVisor, `infrastructure.sandbox.allowNetworkWithoutSandboxedRuntime: true` lets it run; config validation refuses that switch with `instance.holdsProductionData: true` and with a remote `endpoint`.
- **A `DOCKER-USER` rule that drops bridge traffic to private, link-local and metadata addresses**, so that nothing on a container bridge reaches the host's networks even if a proxy check failed:

  ```sh
  iptables -I DOCKER-USER -i br+ -d 10.0.0.0/8 -j DROP
  iptables -I DOCKER-USER -i br+ -d 172.16.0.0/12 -j DROP
  iptables -I DOCKER-USER -i br+ -d 192.168.0.0/16 -j DROP
  iptables -I DOCKER-USER -i br+ -d 169.254.0.0/16 -j DROP
  iptables -I DOCKER-USER -i br+ -d 100.64.0.0/10 -j DROP
  ```

  Add the host's own public addresses the same way, which the proxy cannot tell from any other public address, and drop IPv6 from container bridges to the host (`ip6tables -I INPUT -i br+ -j DROP`): a box's internal network has a link-local IPv6 address on the host side.

- **The engine reachable only by TLS client certificate (`tcp://` with `--tlsverify`) or SSH key (`ssh://`)**, never on a plain TCP port.

Where the module `agentWorkspaces` runs boxes on Docker, config validation requires `instance.holdsProductionData`, `true` or `false`: `true` for an instance with production data or copies of it, staging included. Such an instance runs boxes with network only on a separate sandbox host (`infrastructure.sandbox.endpoint` on another machine; loopback, `localhost` and a socket do not count); without one, a profile with network is refused (`separate_host_required`). Without an endpoint the Docker client runs without `DOCKER_HOST` and `DOCKER_CONTEXT`, so it only drives the engine of its own host.
