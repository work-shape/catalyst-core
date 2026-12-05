---
section: Fixed
---

- **Model calls:** a provider that says it is busy is now waited out like a rate limit instead of failing the run at once. This covers a stream error with type `too_many_requests` or code `no_capacity` (Azure OpenAI at peak load), other busy codes such as `overloaded_error`, `server_overloaded` and `resource_exhausted`, and status 503 or 529 from every adapter. The call is sent again with backoff for up to a minute and honours `Retry-After`. A binding with a `fallback` switches to it at once. When the provider stays busy, the run fails as `RATE_LIMITED`, and the chat tells the person that the model is busy right now: they can write "continue" in about a minute or choose another model in the model picker. A plain 500 is still a server error and is retried twice.
