---
section: Changed
---

- **Users:** The password card on a person's page under Instance > Users has no password field any more, so no typed password is lost when the profile is saved. Its main action mails the person a link to set their own password. The other creates a one-time password: generated, shown once with a copy button, and changed by the person at their next sign-in, before they reach anything else. `users.password.reset` now always sets such a one-time password, and `me.password.change` refuses a new password equal to the current one. An account nobody has signed in to reads "Invited" in the header and in the status field alike.
