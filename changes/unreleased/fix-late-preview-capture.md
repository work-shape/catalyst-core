---
section: Fixed
---

- **Previews:** A picture of a preview stored after its request had ended no longer stays in the conversation. Its artifact and the request's end are written together on the browser's and the server's path, and the picture's object is removed when either fails. The server's path had left the object behind in that case.
