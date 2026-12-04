---
section: Fixed
---

- **Files:** One table of file extensions and media types in `@work-shape/catalyst-core` (`mediaTypeOfFileName`, `fileExtensionOfMediaType`) replaces the separate tables of project files, skill files, workspace command outputs, `web_download` and saved files, mail attachments, the web document source and the Knowledge index. A file now has the same type wherever it comes from: a `.doc`, `.xls`, `.ppt`, `.msg`, `.odt` or `.tiff` no longer arrives as `application/octet-stream` from one source and typed from another. A workspace command's `.md` and `.csv` outputs are now `text/markdown` and `text/csv` instead of `text/plain`, its `.js` `text/javascript` and its `.ts` `text/typescript`.
