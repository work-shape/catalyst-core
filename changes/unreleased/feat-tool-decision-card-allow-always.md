---
section: Changed
---

- **The confirmation card makes "Always allow" findable and asks for a reason only on Deny:** Allow and Always allow are now one joined pair, and Deny stands apart as a quiet button, so Always allow no longer looks like Deny. Somebody who allowed the same action before reads "You have allowed this 2 times before. Always allow?" above the buttons, with Always allow as the emphasised answer. The reason is no longer a link beside Allow: Deny opens a short field, "What should the agent do differently?", which may stay empty, with Deny and Back. On a phone the buttons keep their order and the input preview no longer runs out of the card. `operations.get_run` answers the new `confirmedBefore` on a run that waits for its caller's confirmation and offers Always allow: how often that caller confirmed the operation in the last 90 days. New in `@work-shape/catalyst-ui`: `ButtonGroup`, buttons joined into one pill.
