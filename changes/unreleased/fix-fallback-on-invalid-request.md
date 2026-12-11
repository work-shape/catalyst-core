---
section: Fixed
---

- **Model fallback:** a call whose binding has a fallback now goes to the fallback when the provider refuses the request itself with HTTP 400 before the caller got anything, such as a deployment that does not support a tool the request carries. Until now every run on that binding failed with an internal error although the fallback would have answered. The refused request is not sent to the same route again; the person reads the generic "could not be reached" reason. Refusals for the request's content (content filter), a context that is too long, a rejected continuation and refused keys or rights (401, 403) still fail as before.
