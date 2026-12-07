---
section: Fixed
---

- **Chat:** a conversation has no band at its head, at any width. The thread scrolls to the
  window's top edge, and the sidebar button, the agent picker and Share each stand on an opaque,
  rounded background of their own shape, so no message reads through them. The fade below the
  controls is gone, and so is the band at phone width. Beside a surface the head stays a band.
- **Chat:** one button shows and hides the Resources card and keeps its place. The card's top
  edge is level with the head's controls, its title stands left of the button, and its separate
  close button is gone. Escape closes the card and the keyboard focus stays on the button. Over
  a narrow conversation the card starts below the head, so the head's controls stay in reach,
  and it ends above the composer.
- **Chat:** the text of a conversation reaches the composer. The gap between the thread's short
  fade and the composer card is gone, so the fade ends at the card's top edge.
- **Chat:** the model picker and the context ring stand in a small row under the composer card,
  at its right end, on the start page and in a conversation. The field keeps attach, the text,
  dictation and send. The keys reach the field and send first, then the model, then the context.
  The model menu opens above the card.
- **Projects:** a project's own page no longer repeats the project's name on a chip in the
  composer; the heading above it names the project.
- **UI library:** `FloatingControl` is the opaque ground of one control that floats over
  scrolling content.
