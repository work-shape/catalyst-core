---
section: Fixed
---

- **One broken image no longer ends a run:** an image that is not a whole image of its declared type, such as a PNG a workspace command left half-written when it timed out, is left out of the model request, and a line in its place tells the model to create it again. Where the provider still refuses a request for an image it cannot read (OpenAI-compatible providers, Azure's `invalid_value` included), the run leaves the images it holds out, names each one so the model can view it again, and sends the request once more instead of failing on the primary and the fallback binding.
