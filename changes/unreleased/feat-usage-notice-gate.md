---
section: Added
---

- **Usage notice:** an instance can make every person accept a notice once before they use it.
  `usageNotice` in the release config holds a `version` and the Markdown `text`, as one string or
  one per language, and optionally `acknowledgement`, the sentence beside the checkbox. After sign-in a person who has not accepted the current version sees only the
  notice, a checkbox and **Continue**; the server answers every other call with `403` and
  `details.reason: usage_notice_required`. A new `version` asks everybody again, signed-in
  sessions included. The acceptance is the new operation `me.usage_notice.accept`, and the audit
  event `user.notice_accepted` names the version. Personal API keys, service principals, Workflow
  runs and embedding hosts are not asked. Without `usageNotice` nothing changes.
