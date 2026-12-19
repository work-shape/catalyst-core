---
section: Fixed
---

- **Preview pictures** no longer pass on a working address of the preview. A Page could draw its own address, which holds the person's token, into the picture `preview.capture` takes, and everyone who reads the conversation could open it for up to an hour, with that person's App storage. Once a picture is stored, every address the person was given of the same Page or App before it answers `404` at once, also after the conversation is deleted, and the preview that took the picture loads again on a new address; another open preview of the same Page or App, as in a second tab, loads again when the person opens it. An address now carries the moment it was minted; one minted by an earlier release counts as minted an hour before it expires. An API host of an earlier release refuses an address of this release: while hosts of both releases serve one instance, and after a rollback, an open preview may fail to load files until the person opens it again.
