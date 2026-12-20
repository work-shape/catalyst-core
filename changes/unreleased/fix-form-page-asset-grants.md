---
section: Fixed
---

- **Rights:** `permissions.grant` now takes a right on one form page, such as a deny of `app.publish`, instead of refusing it with `invalid_scope`; before, such a right could only be given for a whole workspace or the instance. A kind that borrows another kind's rights takes a grant on one of its assets. The grant dialog does not offer form pages yet.
