---
section: Changed
---

- **Pictures of a message in one block:** a sent message with several files shows them in one attachment block whose header counts all of them. Its pictures are small square thumbnails, two rows at most, with a "+N" tile for the rest; the other files stay listed below. A thumbnail opens a viewer for the pictures of that message, with arrows, the arrow keys, Escape, and the file name and place ("3 / 12"). A message with a single picture keeps one medium preview that opens the same viewer. A picture a browser cannot show, such as a HEIC photo, is a tile with the file's icon and name. `@work-shape/catalyst-ui` gains `ThumbnailTile` and `Lightbox`, and `UiLabels` gains `previous` and `next`.
